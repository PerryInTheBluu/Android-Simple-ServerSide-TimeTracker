package com.example.util.simpletimetracker.feature_base_adapter.timetableTodo

import com.example.util.simpletimetracker.feature_base_adapter.createRecyclerBindingAdapterDelegate
import com.example.util.simpletimetracker.feature_views.extension.dpToPx
import com.example.util.simpletimetracker.feature_views.extension.getThemedAttr
import com.example.util.simpletimetracker.feature_base_adapter.databinding.ItemTimetableTodoLayoutBinding as Binding
import com.example.util.simpletimetracker.feature_base_adapter.timetableTodo.TimetableTodoViewData as ViewData
import com.example.util.simpletimetracker.feature_views.R as FeatureViewsR

fun createTimetableTodoAdapterDelegate(
    onCheckClick: (ViewData) -> Unit,
    onLongClick: (ViewData) -> Unit = {},
) = createRecyclerBindingAdapterDelegate<ViewData, Binding>(
    Binding::inflate,
) { binding, item, _ ->

    with(binding) {
        item as ViewData

        val checked = if (item.selectionMode) item.isSelected else item.done
        itemTimetableTodoName.text = item.name
        itemTimetableTodoDate.text = item.dateText
        itemTimetableTodoType.text = item.typeLabel
        itemTimetableTodoCheck.isChecked = checked
        itemTimetableTodoCheck.jumpDrawablesToCurrentState()

        if (item.selectionMode && item.isSelected) {
            cardTimetableTodo.strokeWidth = 2.dpToPx()
            cardTimetableTodo.strokeColor = root.context.getThemedAttr(FeatureViewsR.attr.appActiveColor)
            root.alpha = 1f
        } else if (item.selectionMode) {
            cardTimetableTodo.strokeWidth = 0
            root.alpha = 0.72f
        } else {
            cardTimetableTodo.strokeWidth = 0
            root.alpha = 1f
        }

        // The checkbox itself toggles on click; undo that and let the
        // view model write the state and re-render the list.
        itemTimetableTodoCheck.setOnClickListener {
            itemTimetableTodoCheck.isChecked = checked
            onCheckClick(item)
        }
        root.setOnClickListener { onCheckClick(item) }
        root.setOnLongClickListener {
            onLongClick(item)
            true
        }
    }
}
