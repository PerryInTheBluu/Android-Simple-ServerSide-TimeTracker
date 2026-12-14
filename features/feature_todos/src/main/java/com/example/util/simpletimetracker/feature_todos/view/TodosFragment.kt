package com.example.util.simpletimetracker.feature_todos.view

import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.text.Editable
import android.text.TextWatcher
import android.view.LayoutInflater
import android.view.ViewGroup
import android.widget.TextView
import android.widget.Toast
import androidx.core.view.isVisible
import androidx.fragment.app.viewModels
import androidx.recyclerview.widget.GridLayoutManager
import androidx.recyclerview.widget.LinearLayoutManager
import com.example.util.simpletimetracker.core.base.BaseFragment
import com.example.util.simpletimetracker.core.utils.InsetConfiguration
import com.example.util.simpletimetracker.feature_base_adapter.BaseRecyclerAdapter
import com.example.util.simpletimetracker.feature_base_adapter.hintBig.createHintBigAdapterDelegate
import com.example.util.simpletimetracker.feature_base_adapter.loader.createLoaderAdapterDelegate
import com.example.util.simpletimetracker.feature_base_adapter.timetableTodo.TimetableTodoViewData
import com.example.util.simpletimetracker.feature_base_adapter.timetableTodo.createTimetableTodoAdapterDelegate
import com.example.util.simpletimetracker.feature_base_adapter.timetableTodo.createTimetableTodoHeaderAdapterDelegate
import com.example.util.simpletimetracker.feature_todos.interactor.TodosViewDataInteractor.TodoFilter
import com.example.util.simpletimetracker.feature_todos.viewModel.TodosViewModel
import com.example.util.simpletimetracker.feature_views.extension.setOnClick
import com.example.util.simpletimetracker.feature_todos.databinding.TodosFragmentLayoutBinding as Binding
import dagger.hilt.android.AndroidEntryPoint

@AndroidEntryPoint
class TodosFragment : BaseFragment<Binding>() {

    override val inflater: (LayoutInflater, ViewGroup?, Boolean) -> Binding =
        Binding::inflate

    override var insetConfiguration: InsetConfiguration =
        InsetConfiguration.ApplyToView { binding.root }

    private val viewModel: TodosViewModel by viewModels()

    private val todosAdapter: BaseRecyclerAdapter by lazy {
        BaseRecyclerAdapter(
            createLoaderAdapterDelegate(),
            createHintBigAdapterDelegate(),
            createTimetableTodoHeaderAdapterDelegate(),
            createTimetableTodoAdapterDelegate(
                onCheckClick = viewModel::onTodoCheckClick,
                onItemClick = viewModel::onTodoEditClick,
                onStartTimerClick = viewModel::onStartTimerClick,
            ),
        )
    }

    override fun initUi(): Unit = with(binding) {
        val isTablet = resources.configuration.smallestScreenWidthDp >= 600
        rvTodosList.apply {
            layoutManager = if (isTablet) {
                GridLayoutManager(context, 2).apply {
                    spanSizeLookup = object : GridLayoutManager.SpanSizeLookup() {
                        override fun getSpanSize(position: Int): Int {
                            return if (todosAdapter.getItemByPosition(position) is TimetableTodoViewData) 1 else 2
                        }
                    }
                }
            } else {
                LinearLayoutManager(context)
            }
            adapter = todosAdapter
        }

        etTodosSearch.addTextChangedListener(
            object : TextWatcher {
                override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
                override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = Unit
                override fun afterTextChanged(s: Editable?) {
                    viewModel.onSearchQueryChanged(s?.toString().orEmpty())
                }
            },
        )

        chipTodoFilterOpen.setOnClick { viewModel.onFilterSelected(TodoFilter.OPEN) }
        chipTodoFilterToday.setOnClick { viewModel.onFilterSelected(TodoFilter.TODAY) }
        chipTodoFilterOverdue.setOnClick { viewModel.onFilterSelected(TodoFilter.OVERDUE) }
        chipTodoFilterUni.setOnClick { viewModel.onFilterSelected(TodoFilter.UNI) }
        chipTodoFilterDone.setOnClick { viewModel.onFilterSelected(TodoFilter.DONE) }

        btnTodosClearDone.setOnClick(viewModel::onClearDoneClick)
        btnTodosAdd.setOnClick(viewModel::onAddTodoClick)
    }

    override fun onResume() {
        super.onResume()
        viewModel.onVisible()
    }

    override fun onPause() {
        super.onPause()
        viewModel.onHidden()
    }

    override fun initViewModel() {
        with(viewModel) {
            todos.observe(todosAdapter::replace)
            currentFilter.observe(::renderFilterChips)
            clearDoneVisible.observe { visible ->
                binding.btnTodosClearDone.isVisible = visible
            }
            editorEvent.observe { payload ->
                TodoEditorDialogHelper.showEditor(
                    context = requireContext(),
                    payload = payload,
                    onSave = viewModel::onSaveTodo,
                    onDelete = viewModel::onDeleteTodo,
                )
            }
            activityPickerEvent.observe { payload ->
                TodoEditorDialogHelper.showActivityPicker(
                    context = requireContext(),
                    payload = payload,
                    onPicked = { actId -> viewModel.onActivityPickedForTimer(actId, payload.comment) },
                )
            }
            toastMessage.observe { msg ->
                Toast.makeText(requireContext(), msg, Toast.LENGTH_SHORT).show()
            }
        }
    }

    private fun renderFilterChips(activeFilter: TodoFilter) = with(binding) {
        val pairs = listOf(
            chipTodoFilterOpen to TodoFilter.OPEN,
            chipTodoFilterToday to TodoFilter.TODAY,
            chipTodoFilterOverdue to TodoFilter.OVERDUE,
            chipTodoFilterUni to TodoFilter.UNI,
            chipTodoFilterDone to TodoFilter.DONE,
        )
        for ((view, filter) in pairs) {
            styleChip(view, selected = filter == activeFilter)
        }
    }

    private fun styleChip(view: TextView, selected: Boolean) {
        val bg = GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = 999f
            if (selected) {
                setColor(Color.parseColor("#89A7C2"))
            } else {
                setColor(Color.argb(35, 154, 161, 178))
            }
        }
        view.background = bg
        view.setTextColor(if (selected) Color.parseColor("#11151C") else Color.parseColor("#9AA1B2"))
    }

    companion object {
        fun newInstance(): TodosFragment = TodosFragment()
    }
}
