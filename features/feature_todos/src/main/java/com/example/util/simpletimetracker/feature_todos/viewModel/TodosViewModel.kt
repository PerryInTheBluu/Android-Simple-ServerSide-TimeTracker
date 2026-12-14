package com.example.util.simpletimetracker.feature_todos.viewModel

import androidx.lifecycle.LiveData
import androidx.lifecycle.MutableLiveData
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.example.util.simpletimetracker.core.R
import com.example.util.simpletimetracker.core.base.SingleLiveEvent
import com.example.util.simpletimetracker.core.extension.set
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

    private var activeFilter: TodoFilter = TodoFilter.OPEN
    private var searchQuery: String = ""
    private var isVisible: Boolean = false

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
        viewModelScope.launch {
            todosViewDataInteractor.setDone(item.id, !item.done)
            if (isVisible) update()
        }
    }

    fun onTodoEditClick(item: TimetableTodoViewData) {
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
                eventId = 0L,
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
            val event = if (todo.eventId != 0L) {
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

    private suspend fun loadActiveActivities(): List<RecordType> {
        return recordTypeInteractor.getAll()
            .filter { !it.hidden }
            .sortedBy { it.name }
    }

    private fun update() {
        viewModelScope.launch {
            val result = todosViewDataInteractor.getViewData(activeFilter, searchQuery)
            todos.set(result.items)
            clearDoneVisible.set(activeFilter == TodoFilter.DONE && result.hasCompletedTodos)
        }
    }
}
