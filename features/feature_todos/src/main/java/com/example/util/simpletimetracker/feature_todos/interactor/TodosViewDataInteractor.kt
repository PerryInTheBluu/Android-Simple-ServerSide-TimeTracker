package com.example.util.simpletimetracker.feature_todos.interactor

import android.graphics.Color
import com.example.util.simpletimetracker.core.R
import com.example.util.simpletimetracker.core.mapper.ColorMapper
import com.example.util.simpletimetracker.core.repo.ResourceRepo
import com.example.util.simpletimetracker.domain.notifications.interactor.LocalDataChangedBus
import com.example.util.simpletimetracker.domain.prefs.interactor.PrefsInteractor
import com.example.util.simpletimetracker.domain.recordType.interactor.RecordTypeInteractor
import com.example.util.simpletimetracker.domain.recordType.model.RecordType
import com.example.util.simpletimetracker.domain.timetable.model.TimetableEvent
import com.example.util.simpletimetracker.domain.timetable.model.TimetableTodo
import com.example.util.simpletimetracker.domain.timetable.repo.TimetableRepo
import com.example.util.simpletimetracker.feature_base_adapter.ViewHolderType
import com.example.util.simpletimetracker.feature_base_adapter.hintBig.HintBigViewData
import com.example.util.simpletimetracker.feature_base_adapter.timetableTodo.TimetableTodoHeaderViewData
import com.example.util.simpletimetracker.feature_base_adapter.timetableTodo.TimetableTodoViewData
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.Locale
import javax.inject.Inject

/**
 * Builds the todos tab content with section grouping, filters, search,
 * priority, due dates, notes preview, and activity/timetable linking.
 */
class TodosViewDataInteractor @Inject constructor(
    private val timetableRepo: TimetableRepo,
    private val recordTypeInteractor: RecordTypeInteractor,
    private val prefsInteractor: PrefsInteractor,
    private val colorMapper: ColorMapper,
    private val resourceRepo: ResourceRepo,
) {

    enum class TodoFilter {
        OPEN,
        TODAY,
        OVERDUE,
        UNI,
        DONE,
    }

    data class ViewResult(
        val items: List<ViewHolderType>,
        val hasCompletedTodos: Boolean,
    )

    suspend fun getViewData(
        filter: TodoFilter,
        query: String,
    ): ViewResult {
        val todos = timetableRepo.getAllTodos()
        val hasCompletedTodos = todos.any { it.done }
        if (todos.isEmpty()) {
            return ViewResult(listOf(mapToEmpty()), hasCompletedTodos = false)
        }

        val isDarkTheme = prefsInteractor.getDarkMode()
        val events = timetableRepo.getAllEvents().associateBy { it.id }
        val activities = recordTypeInteractor.getAll().associateBy { it.id }
        val today = LocalDate.now()
        val todayStr = today.toString()
        val queryLower = query.trim().lowercase(Locale.getDefault())

        val matching = todos.filter { todo ->
            val dueDate = todo.date?.takeIf { it.isNotBlank() }
            val matchesFilter = when (filter) {
                TodoFilter.OPEN -> !todo.done
                TodoFilter.TODAY -> !todo.done && dueDate == todayStr
                TodoFilter.OVERDUE -> !todo.done && dueDate != null && dueDate < todayStr
                TodoFilter.UNI -> !todo.done && (
                    todo.eventId != 0L ||
                        todo.type != TimetableTodo.Type.GENERAL
                    )
                TodoFilter.DONE -> todo.done
            }
            if (!matchesFilter) return@filter false

            if (queryLower.isEmpty()) return@filter true
            val eventName = events[todo.eventId]?.name.orEmpty().lowercase(Locale.getDefault())
            val activityName = resolveActivity(todo, events, activities)?.name.orEmpty().lowercase(Locale.getDefault())
            todo.text.lowercase(Locale.getDefault()).contains(queryLower) ||
                todo.notes.lowercase(Locale.getDefault()).contains(queryLower) ||
                eventName.contains(queryLower) ||
                activityName.contains(queryLower)
        }

        if (matching.isEmpty()) {
            return ViewResult(listOf(mapToEmpty()), hasCompletedTodos = hasCompletedTodos)
        }

        val items = mutableListOf<ViewHolderType>()
        if (filter == TodoFilter.DONE) {
            val sorted = matching.sortedWith(todoComparator())
            items.add(
                TimetableTodoHeaderViewData(
                    sectionKey = "done",
                    title = resourceRepo.getString(R.string.todos_section_done),
                    count = sorted.size,
                ),
            )
            sorted.forEach { items.add(mapTodoItem(it, events, activities, today, isDarkTheme)) }
        } else {
            val overdue = mutableListOf<TimetableTodo>()
            val dueToday = mutableListOf<TimetableTodo>()
            val upcoming = mutableListOf<TimetableTodo>()
            val undated = mutableListOf<TimetableTodo>()

            for (todo in matching) {
                val due = todo.date?.takeIf { it.isNotBlank() }
                when {
                    due == null -> undated.add(todo)
                    due < todayStr -> overdue.add(todo)
                    due == todayStr -> dueToday.add(todo)
                    else -> upcoming.add(todo)
                }
            }

            appendSection(items, "overdue", R.string.todos_section_overdue, overdue, events, activities, today, isDarkTheme)
            appendSection(items, "today", R.string.todos_section_today, dueToday, events, activities, today, isDarkTheme)
            appendSection(items, "upcoming", R.string.todos_section_upcoming, upcoming, events, activities, today, isDarkTheme)
            appendSection(items, "undated", R.string.todos_section_undated, undated, events, activities, today, isDarkTheme)
        }

        return ViewResult(
            items = items.ifEmpty { listOf(mapToEmpty()) },
            hasCompletedTodos = hasCompletedTodos,
        )
    }

    suspend fun getTodo(todoId: Long): TimetableTodo? {
        return timetableRepo.getAllTodos().firstOrNull { it.id == todoId }
    }

    suspend fun setDone(todoId: Long, done: Boolean) {
        timetableRepo.setTodoDone(todoId, done)
        LocalDataChangedBus.publish()
    }

    suspend fun saveTodo(todo: TimetableTodo): Long {
        val cleaned = todo.copy(
            text = todo.text.trim(),
            notes = todo.notes.trim(),
            date = todo.date?.trim()?.takeIf { it.isNotEmpty() },
        )
        if (cleaned.text.isEmpty()) return 0L
        val id = timetableRepo.addTodo(cleaned)
        LocalDataChangedBus.publish()
        return id
    }

    suspend fun deleteTodo(todoId: Long) {
        timetableRepo.removeTodo(todoId)
        LocalDataChangedBus.publish()
    }

    suspend fun clearDoneTodos() {
        val doneList = timetableRepo.getAllTodos().filter { it.done }
        if (doneList.isEmpty()) return
        doneList.forEach { timetableRepo.removeTodo(it.id) }
        LocalDataChangedBus.publish()
    }

    private fun appendSection(
        out: MutableList<ViewHolderType>,
        sectionKey: String,
        titleRes: Int,
        list: List<TimetableTodo>,
        events: Map<Long, TimetableEvent>,
        activities: Map<Long, RecordType>,
        today: LocalDate,
        isDarkTheme: Boolean,
    ) {
        if (list.isEmpty()) return
        val sorted = list.sortedWith(todoComparator())
        out.add(
            TimetableTodoHeaderViewData(
                sectionKey = sectionKey,
                title = resourceRepo.getString(titleRes),
                count = sorted.size,
            ),
        )
        sorted.forEach { out.add(mapTodoItem(it, events, activities, today, isDarkTheme)) }
    }

    private fun todoComparator(): Comparator<TimetableTodo> {
        return compareBy<TimetableTodo> { it.date ?: "9999-12-31" }
            .thenByDescending { it.priority }
            .thenBy { it.type.ordinal }
            .thenBy { it.id }
    }

    private fun resolveActivity(
        todo: TimetableTodo,
        events: Map<Long, TimetableEvent>,
        activities: Map<Long, RecordType>,
    ): RecordType? {
        val id = todo.activityTypeId ?: events[todo.eventId]?.activityTypeId ?: return null
        return activities[id]
    }

    private fun mapTodoItem(
        todo: TimetableTodo,
        events: Map<Long, TimetableEvent>,
        activities: Map<Long, RecordType>,
        today: LocalDate,
        isDarkTheme: Boolean,
    ): TimetableTodoViewData {
        val event = events[todo.eventId]
        val activity = resolveActivity(todo, events, activities)
        val typeText = typeLabel(todo.type)
        val title = todo.text.ifBlank { typeText }

        val contextParts = buildList {
            if (event != null) {
                add(event.name)
            } else if (activity != null) {
                add(activity.name)
            }
            if (todo.type != TimetableTodo.Type.GENERAL || isEmpty()) {
                add(typeText)
            }
        }

        val dueStr = todo.date?.takeIf { it.isNotBlank() }
        val todayStr = today.toString()
        val isOverdue = !todo.done && dueStr != null && dueStr < todayStr
        val isDueToday = !todo.done && dueStr == todayStr

        val accentColor = activity?.color
            ?.let { colorMapper.mapToColorInt(it, isDarkTheme) }
            ?: Color.parseColor("#89A7C2")

        return TimetableTodoViewData(
            id = todo.id,
            title = title,
            subtitle = contextParts.joinToString(" · "),
            notesPreview = todo.notes.replace('\n', ' ').trim(),
            dateText = dueStr?.let { formatDate(it, today) }.orEmpty(),
            isOverdue = isOverdue,
            isDueToday = isDueToday,
            priority = todo.priority,
            priorityLabel = priorityLabel(todo.priority),
            accentColor = accentColor,
            done = todo.done,
            startTimerContentDescription = resourceRepo.getString(R.string.todos_start_timer_desc),
        )
    }

    private fun typeLabel(type: TimetableTodo.Type): String {
        return when (type) {
            TimetableTodo.Type.PREPARATION ->
                resourceRepo.getString(R.string.timetable_todo_preparation)
            TimetableTodo.Type.FOLLOW_UP ->
                resourceRepo.getString(R.string.timetable_todo_follow_up)
            TimetableTodo.Type.GENERAL ->
                resourceRepo.getString(R.string.timetable_todo_general)
        }
    }

    private fun priorityLabel(priority: Int): String {
        return when {
            priority >= TimetableTodo.PRIORITY_URGENT ->
                resourceRepo.getString(R.string.todos_priority_urgent)
            priority == TimetableTodo.PRIORITY_HIGH ->
                resourceRepo.getString(R.string.todos_priority_high)
            else -> ""
        }
    }

    private fun formatDate(date: String, today: LocalDate): String {
        return runCatching {
            val parsed = LocalDate.parse(date)
            when (parsed) {
                today -> resourceRepo.getString(R.string.todos_date_today)
                today.plusDays(1) -> resourceRepo.getString(R.string.todos_date_tomorrow)
                else -> parsed.format(DateTimeFormatter.ofPattern("EE, d.M.", Locale.getDefault()))
            }
        }.getOrDefault(date)
    }

    private fun mapToEmpty(): HintBigViewData {
        return HintBigViewData(
            text = resourceRepo.getString(R.string.todos_empty_hint),
            infoIconVisible = true,
            closeIconVisible = false,
        )
    }
}
