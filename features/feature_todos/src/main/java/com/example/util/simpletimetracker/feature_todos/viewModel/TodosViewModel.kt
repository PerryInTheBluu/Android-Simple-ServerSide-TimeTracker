package com.example.util.simpletimetracker.feature_todos.viewModel

import androidx.lifecycle.LiveData
import androidx.lifecycle.MutableLiveData
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.example.util.simpletimetracker.core.R
import com.example.util.simpletimetracker.core.base.SingleLiveEvent
import com.example.util.simpletimetracker.core.extension.set
import com.example.util.simpletimetracker.core.interactor.SnackBarMessageNavigationInteractor
import com.example.util.simpletimetracker.core.repo.ResourceRepo
import com.example.util.simpletimetracker.domain.notifications.interactor.LocalDataChangedBus
import com.example.util.simpletimetracker.domain.record.interactor.AddRunningRecordMediator
import com.example.util.simpletimetracker.domain.recordType.interactor.RecordTypeInteractor
import com.example.util.simpletimetracker.domain.recordType.model.RecordType
import com.example.util.simpletimetracker.domain.timetable.model.TimetableEvent
import com.example.util.simpletimetracker.domain.timetable.model.TimetableTodo
import com.example.util.simpletimetracker.domain.timetable.repo.TimetableRepo
import com.example.util.simpletimetracker.feature_base_adapter.ViewHolderType
import com.example.util.simpletimetracker.feature_base_adapter.timetableTodo.TimetableTodoViewData
import com.example.util.simpletimetracker.feature_todos.interactor.TodosViewDataInteractor
import com.example.util.simpletimetracker.feature_todos.interactor.TodosViewDataInteractor.TodoFilter
import dagger.hilt.android.lifecycle.HiltViewModel
import java.time.LocalDate
import javax.inject.Inject
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch

@HiltViewModel
class TodosViewModel @Inject constructor(
    private val todosViewDataInteractor: TodosViewDataInteractor,
    private val timetableRepo: TimetableRepo,
    private val recordTypeInteractor: RecordTypeInteractor,
    private val addRunningRecordMediator: AddRunningRecordMediator,
    private val resourceRepo: ResourceRepo,
    private val snackBarMessageNavigationInteractor: SnackBarMessageNavigationInteractor,
) : ViewModel() {

    data class EditorPayload(
        val todo: TimetableTodo,
        val events: List<TimetableEvent>,
        val activities: List<RecordType>,
    )

    data class ActivityPickerPayload(
        val todoId: Long,
        val comment: String,
        val activities: List<RecordType>,
    )

    data class SelectionState(
        val isSelectionMode: Boolean = false,
        val selectedCount: Int = 0,
        val allSelected: Boolean = false,
    )

    val todos: LiveData<List<ViewHolderType>> by lazy {
        MutableLiveData<List<ViewHolderType>>()
    }

    val currentFilter: LiveData<TodoFilter> by lazy {
        MutableLiveData(TodoFilter.OPEN)
    }

    val clearDoneVisible: LiveData<Boolean> by lazy {
        MutableLiveData(false)
    }

    val editorEvent: SingleLiveEvent<EditorPayload> by lazy {
        SingleLiveEvent()
    }

    val activityPickerEvent: SingleLiveEvent<ActivityPickerPayload> by lazy {
        SingleLiveEvent()
    }

    val toastMessage: SingleLiveEvent<String> by lazy {
        SingleLiveEvent()
    }

    val selectionState: LiveData<SelectionState> by lazy {
        MutableLiveData(SelectionState())
    }

    private var activeFilter: TodoFilter = TodoFilter.OPEN
    private var searchQuery: String = ""
    private var isVisible: Boolean = false
    private var selectionMode: Boolean = false
    private val selectedIds: MutableSet<Long> = mutableSetOf()
    private var visibleTodoIds: List<Long> = emptyList()

    init {
        viewModelScope.launch {
            LocalDataChangedBus.events.collectLatest {
                if (isVisible) update()
            }
        }
    }

    fun onVisible() {
        isVisible = true
        update()
    }

    fun onHidden() {
        isVisible = false
        if (selectionMode || selectedIds.isNotEmpty()) {
            selectionMode = false
            selectedIds.clear()
            selectionState.set(SelectionState())
        }
    }

    fun onFilterSelected(filter: TodoFilter) {
        if (activeFilter == filter) return
        activeFilter = filter
        currentFilter.set(filter)
        update()
    }

    fun onSearchQueryChanged(query: String) {
        if (searchQuery == query) return
        searchQuery = query
        update()
    }

    fun onTodoCheckClick(item: TimetableTodoViewData) {
        if (selectionMode) {
            toggleSelection(item.id)
            return
        }
        viewModelScope.launch {
            todosViewDataInteractor.setDone(item.id, !item.done)
            if (isVisible) update()
        }
    }

    fun onTodoEditClick(item: TimetableTodoViewData) {
        if (selectionMode) {
            toggleSelection(item.id)
            return
        }
        viewModelScope.launch {
            val todo = todosViewDataInteractor.getTodo(item.id) ?: return@launch
            val events = loadDistinctEvents()
            val activities = loadActiveActivities()
            editorEvent.set(EditorPayload(todo = todo, events = events, activities = activities))
        }
    }

    fun onAddTodoClick() {
        viewModelScope.launch {
            val events = loadDistinctEvents()
            val activities = loadActiveActivities()
            val draft = TimetableTodo(
                id = 0L,
                eventId = TimetableTodo.NO_EVENT_ID,
                date = LocalDate.now().toString(),
                text = "",
                done = false,
                type = TimetableTodo.Type.GENERAL,
                priority = TimetableTodo.PRIORITY_NORMAL,
                notes = "",
                activityTypeId = null,
            )
            editorEvent.set(EditorPayload(todo = draft, events = events, activities = activities))
        }
    }

    fun onSaveTodo(todo: TimetableTodo) {
        viewModelScope.launch {
            todosViewDataInteractor.saveTodo(todo)
            if (isVisible) update()
        }
    }

    fun onDeleteTodo(todoId: Long) {
        if (todoId == 0L) return
        viewModelScope.launch {
            todosViewDataInteractor.deleteTodo(todoId)
            if (isVisible) update()
        }
    }

    fun onClearDoneClick() {
        viewModelScope.launch {
            todosViewDataInteractor.clearDoneTodos()
            if (isVisible) update()
        }
    }

    fun onStartTimerClick(item: TimetableTodoViewData) {
        viewModelScope.launch {
            val todo = todosViewDataInteractor.getTodo(item.id) ?: return@launch
            val event = if (todo.eventId != TimetableTodo.NO_EVENT_ID) {
                timetableRepo.getAllEvents().firstOrNull { it.id == todo.eventId }
            } else {
                null
            }
            val comment = todo.text.ifBlank { event?.name.orEmpty() }
            val directActivityId = todo.activityTypeId ?: event?.activityTypeId
            val activities = loadActiveActivities()
            val activity = directActivityId?.let { id -> activities.firstOrNull { it.id == id } }

            if (activity != null) {
                startTimerInternal(activity, comment)
            } else if (activities.isNotEmpty()) {
                activityPickerEvent.set(
                    ActivityPickerPayload(
                        todoId = todo.id,
                        comment = comment,
                        activities = activities,
                    ),
                )
            }
        }
    }

    fun onActivityPickedForTimer(activityId: Long, comment: String) {
        viewModelScope.launch {
            val activity = loadActiveActivities().firstOrNull { it.id == activityId } ?: return@launch
            startTimerInternal(activity, comment)
        }
    }

    private suspend fun startTimerInternal(activity: RecordType, comment: String) {
        addRunningRecordMediator.startTimer(
            typeId = activity.id,
            tags = emptyList(),
            comment = comment,
        )
        LocalDataChangedBus.publish()
        toastMessage.set(resourceRepo.getString(R.string.todos_timer_started, activity.name))
    }

    private suspend fun loadDistinctEvents(): List<TimetableEvent> {
        return timetableRepo.getAllEvents()
            .distinctBy { it.name }
            .sortedBy { it.name }
    }

    private fun toggleSelection(id: Long) {
        if (!selectedIds.add(id)) {
            selectedIds.remove(id)
        }
        if (isVisible) update()
    }

    fun onTodoLongClick(item: TimetableTodoViewData) {
        selectionMode = true
        selectedIds.add(item.id)
        if (isVisible) update()
    }

    fun onSelectAllToggleClick() {
        if (!selectionMode || visibleTodoIds.isEmpty()) return
        if (selectedIds.containsAll(visibleTodoIds)) {
            selectedIds.clear()
        } else {
            selectedIds.clear()
            selectedIds.addAll(visibleTodoIds)
        }
        if (isVisible) update()
    }

    fun onCancelSelectionClick() {
        selectionMode = false
        selectedIds.clear()
        if (isVisible) update()
    }

    fun onDeleteSelectedClick() {
        val ids = selectedIds.toList()
        if (ids.isEmpty()) return
        selectionMode = false
        selectedIds.clear()
        viewModelScope.launch {
            val removed = todosViewDataInteractor.removeTodos(ids)
            if (isVisible) update()
            if (removed.isEmpty()) return@launch
            val message = if (removed.size == 1) {
                resourceRepo.getString(R.string.todos_removed)
            } else {
                resourceRepo.getString(R.string.todos_removed_multiple, removed.size)
            }
            snackBarMessageNavigationInteractor.showDeleteUndoMessage(
                message = message,
                onUndo = {
                    viewModelScope.launch {
                        todosViewDataInteractor.restoreTodos(removed)
                        if (isVisible) update()
                    }
                },
                onDismiss = {},
            )
        }
    }

    private suspend fun loadActiveActivities(): List<RecordType> {
        return recordTypeInteractor.getAll()
            .filter { !it.hidden }
            .sortedBy { it.name }
    }

    private fun update() {
        viewModelScope.launch {
            val result = todosViewDataInteractor.getViewData(
                filter = activeFilter,
                query = searchQuery,
                selectionMode = selectionMode,
                selectedIds = selectedIds,
            )
            visibleTodoIds = result.items.filterIsInstance<TimetableTodoViewData>().map { it.id }
            selectedIds.retainAll(visibleTodoIds.toSet())
            if (visibleTodoIds.isEmpty()) {
                selectionMode = false
            }
            val finalItems = if (selectionMode) {
                result.items.map { viewHolder ->
                    if (viewHolder is TimetableTodoViewData) {
                        viewHolder.copy(
                            selectionMode = true,
                            isSelected = viewHolder.id in selectedIds,
                        )
                    } else {
                        viewHolder
                    }
                }
            } else {
                result.items
            }
            todos.set(finalItems)
            clearDoneVisible.set(activeFilter == TodoFilter.DONE && result.hasCompletedTodos)
            selectionState.set(
                SelectionState(
                    isSelectionMode = selectionMode,
                    selectedCount = selectedIds.size,
                    allSelected = visibleTodoIds.isNotEmpty() && selectedIds.containsAll(visibleTodoIds),
                ),
            )
        }
    }
}
