package com.example.util.simpletimetracker.feature_todos.viewModel

import androidx.lifecycle.LiveData
import androidx.lifecycle.MutableLiveData
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.example.util.simpletimetracker.core.R
import com.example.util.simpletimetracker.core.extension.set
import com.example.util.simpletimetracker.core.interactor.SnackBarMessageNavigationInteractor
import com.example.util.simpletimetracker.core.repo.ResourceRepo
import com.example.util.simpletimetracker.domain.timetable.model.TimetableTodo
import com.example.util.simpletimetracker.domain.timetable.repo.TimetableRepo
import com.example.util.simpletimetracker.feature_base_adapter.ViewHolderType
import com.example.util.simpletimetracker.feature_base_adapter.timetableTodo.TimetableTodoViewData
import com.example.util.simpletimetracker.feature_todos.interactor.TodosViewDataInteractor
import com.example.util.simpletimetracker.feature_todos.model.TimetableTodoSubjectAction
import com.example.util.simpletimetracker.navigation.Router
import com.example.util.simpletimetracker.navigation.params.screen.OptionsListParams
import com.example.util.simpletimetracker.navigation.params.screen.TextInputDialogParams
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.launch

@HiltViewModel
class TodosViewModel @Inject constructor(
    private val todosViewDataInteractor: TodosViewDataInteractor,
    private val timetableRepo: TimetableRepo,
    private val resourceRepo: ResourceRepo,
    private val router: Router,
    private val snackBarMessageNavigationInteractor: SnackBarMessageNavigationInteractor,
) : ViewModel() {

    data class SelectionState(
        val isSelectionMode: Boolean = false,
        val selectedCount: Int = 0,
        val allSelected: Boolean = false,
    )

    val todos: LiveData<List<ViewHolderType>> by lazy {
        MutableLiveData<List<ViewHolderType>>()
    }

    val selectionState: LiveData<SelectionState> by lazy {
        MutableLiveData(SelectionState())
    }

    private var isVisible: Boolean = false
    private var selectionMode: Boolean = false
    private val selectedIds: MutableSet<Long> = mutableSetOf()
    private var visibleTodoIds: List<Long> = emptyList()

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

    fun onTodoClick(item: TimetableTodoViewData) {
        if (selectionMode) {
            if (!selectedIds.add(item.id)) {
                selectedIds.remove(item.id)
            }
            if (isVisible) update()
            return
        }
        viewModelScope.launch {
            todosViewDataInteractor.setDone(item.id, !item.done)
            if (isVisible) update()
        }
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

    // Opens the subject selection of the add todo flow (general without subject +
    // distinct timetable subjects if present), or jumps straight to text input
    // when no timetable events exist.
    fun onAddTodoClick() = viewModelScope.launch {
        val subjects = timetableRepo.getAllEvents()
            .distinctBy { it.name }
            .sortedBy { it.name }
        if (subjects.isEmpty()) {
            onSubjectSelected(TimetableTodo.NO_EVENT_ID)
            return@launch
        }
        val items = buildList {
            add(
                OptionsListParams.Item(
                    id = TimetableTodoSubjectAction(eventId = TimetableTodo.NO_EVENT_ID),
                    text = resourceRepo.getString(R.string.todos_general_option),
                    icon = null,
                ),
            )
            subjects.forEach { event ->
                add(
                    OptionsListParams.Item(
                        id = TimetableTodoSubjectAction(eventId = event.id),
                        text = event.name,
                        icon = null,
                    ),
                )
            }
        }
        router.navigate(OptionsListParams(items))
    }

    fun onSubjectSelected(eventId: Long) {
        router.navigate(
            TextInputDialogParams(
                tag = TAG_TODO_EVENT + eventId,
                title = resourceRepo.getString(R.string.todos_add_title),
                hint = resourceRepo.getString(R.string.todos_add_hint),
            ),
        )
    }

    fun onTodoTextInput(text: String, tag: String?) = viewModelScope.launch {
        if (!tag.orEmpty().startsWith(TAG_TODO_EVENT)) return@launch
        val eventId = tag.orEmpty().removePrefix(TAG_TODO_EVENT).toLongOrNull() ?: return@launch
        todosViewDataInteractor.addGeneralTodo(eventId, text)
        if (isVisible) update()
    }

    private fun update() {
        viewModelScope.launch {
            val rawViewData = todosViewDataInteractor.getViewData(
                selectionMode = selectionMode,
                selectedIds = selectedIds,
            )
            visibleTodoIds = rawViewData.filterIsInstance<TimetableTodoViewData>().map { it.id }
            selectedIds.retainAll(visibleTodoIds.toSet())
            if (visibleTodoIds.isEmpty()) {
                selectionMode = false
            }
            val finalViewData = rawViewData.map { viewHolder ->
                if (viewHolder is TimetableTodoViewData) {
                    viewHolder.copy(
                        selectionMode = selectionMode,
                        isSelected = viewHolder.id in selectedIds,
                    )
                } else {
                    viewHolder
                }
            }
            todos.set(finalViewData)
            selectionState.set(
                SelectionState(
                    isSelectionMode = selectionMode,
                    selectedCount = selectedIds.size,
                    allSelected = visibleTodoIds.isNotEmpty() && selectedIds.containsAll(visibleTodoIds),
                ),
            )
        }
    }

    companion object {
        private const val TAG_TODO_EVENT = "TODOS_EVENT_"
    }
}
