package com.example.util.simpletimetracker.feature_todos.interactor

import com.example.util.simpletimetracker.core.R
import com.example.util.simpletimetracker.core.repo.ResourceRepo
import com.example.util.simpletimetracker.domain.timetable.model.TimetableTodo
import com.example.util.simpletimetracker.domain.notifications.interactor.LocalDataChangedBus
import com.example.util.simpletimetracker.domain.timetable.repo.TimetableRepo
import com.example.util.simpletimetracker.feature_base_adapter.ViewHolderType
import com.example.util.simpletimetracker.feature_base_adapter.hintBig.HintBigViewData
import com.example.util.simpletimetracker.feature_base_adapter.timetableTodo.TimetableTodoViewData
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.Locale
import javax.inject.Inject

/**
 * Builds the todos tab content: open preparation and general todos and
 * all follow-up todos. Done preparations disappear, done follow-ups stay
 * visible with a set checkmark.
 */
class TodosViewDataInteractor @Inject constructor(
    private val timetableRepo: TimetableRepo,
    private val resourceRepo: ResourceRepo,
) {

    suspend fun getViewData(
        selectionMode: Boolean = false,
        selectedIds: Set<Long> = emptySet(),
    ): List<ViewHolderType> {
        val todos = timetableRepo.getAllTodos()
        if (todos.isEmpty()) return listOf(mapToEmpty())

        val events = timetableRepo.getAllEvents().associateBy { it.id }

        val items = todos
            .filter { todo ->
                when (todo.type) {
                    TimetableTodo.Type.PREPARATION,
                    TimetableTodo.Type.GENERAL,
                    -> !todo.done
                    TimetableTodo.Type.FOLLOW_UP -> true
                }
            }
            .sortedWith(
                compareBy<TimetableTodo> { it.date.orEmpty() }
                    .thenBy { it.type.ordinal }
                    .thenBy { it.id },
            )
            .mapNotNull { todo ->
                val name: String
                val typeLabel: String
                if (todo.eventId == TimetableTodo.NO_EVENT_ID) {
                    name = todo.text.ifEmpty { resourceRepo.getString(R.string.timetable_todo_general) }
                    typeLabel = resourceRepo.getString(R.string.todos_general_label)
                } else {
                    val event = events[todo.eventId] ?: return@mapNotNull null
                    name = event.name
                    typeLabel = typeLabel(todo)
                }
                TimetableTodoViewData(
                    id = todo.id,
                    name = name,
                    dateText = todo.date?.let(::formatDate).orEmpty(),
                    typeLabel = typeLabel,
                    done = todo.done,
                    selectionMode = selectionMode,
                    isSelected = todo.id in selectedIds,
                )
            }

        return items.ifEmpty { listOf(mapToEmpty()) }
    }

    suspend fun setDone(todoId: Long, done: Boolean) {
        timetableRepo.setTodoDone(todoId, done)
        LocalDataChangedBus.publish()
    }

    suspend fun removeTodo(todoId: Long): TimetableTodo? {
        val existing = timetableRepo.getAllTodos().firstOrNull { it.id == todoId } ?: return null
        timetableRepo.removeTodo(todoId)
        LocalDataChangedBus.publish()
        return existing
    }

    suspend fun removeTodos(todoIds: Collection<Long>): List<TimetableTodo> {
        val idSet = todoIds.toSet()
        if (idSet.isEmpty()) return emptyList()
        val removed = timetableRepo.getAllTodos().filter { it.id in idSet }
        if (removed.isEmpty()) return emptyList()
        removed.forEach { timetableRepo.removeTodo(it.id) }
        LocalDataChangedBus.publish()
        return removed
    }

    suspend fun restoreTodo(todo: TimetableTodo) {
        timetableRepo.addTodo(todo.copy(id = 0))
        LocalDataChangedBus.publish()
    }

    suspend fun restoreTodos(todos: List<TimetableTodo>) {
        if (todos.isEmpty()) return
        todos.forEach { timetableRepo.addTodo(it.copy(id = 0)) }
        LocalDataChangedBus.publish()
    }

    /**
     * Creates a manually added general todo; the text is shown on the
     * todo card. Blank text is ignored.
     */
    suspend fun addGeneralTodo(
        eventId: Long = TimetableTodo.NO_EVENT_ID,
        text: String,
    ) {
        val trimmed = text.trim()
        if (trimmed.isEmpty()) return
        timetableRepo.addTodo(
            TimetableTodo(
                eventId = eventId,
                date = LocalDate.now().toString(),
                text = trimmed,
                done = false,
                type = TimetableTodo.Type.GENERAL,
            ),
        )
        LocalDataChangedBus.publish()
    }

    private fun typeLabel(todo: TimetableTodo): String {
        return when (todo.type) {
            TimetableTodo.Type.PREPARATION ->
                resourceRepo.getString(R.string.timetable_todo_preparation)
            TimetableTodo.Type.FOLLOW_UP ->
                resourceRepo.getString(R.string.timetable_todo_follow_up)
            // Manually created todos show their text instead of the
            // generic label.
            TimetableTodo.Type.GENERAL ->
                todo.text.ifEmpty { resourceRepo.getString(R.string.timetable_todo_general) }
        }
    }

    private fun formatDate(date: String): String {
        return runCatching {
            LocalDate.parse(date).format(DateTimeFormatter.ofPattern("EE, d.M.", Locale.getDefault()))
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
