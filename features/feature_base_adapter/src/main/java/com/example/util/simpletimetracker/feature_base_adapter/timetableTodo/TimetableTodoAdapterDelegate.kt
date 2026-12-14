package com.example.util.simpletimetracker.feature_base_adapter.timetableTodo

import android.graphics.Color
import android.graphics.Paint
import android.graphics.drawable.GradientDrawable
import androidx.core.view.isVisible
import com.example.util.simpletimetracker.feature_base_adapter.createRecyclerBindingAdapterDelegate
import com.example.util.simpletimetracker.feature_views.extension.dpToPx
import com.example.util.simpletimetracker.feature_views.extension.getThemedAttr
import com.example.util.simpletimetracker.feature_base_adapter.databinding.ItemTimetableTodoLayoutBinding as Binding
import com.example.util.simpletimetracker.feature_base_adapter.timetableTodo.TimetableTodoViewData as ViewData
import com.example.util.simpletimetracker.feature_views.R as FeatureViewsR

private fun pillBackground(colorInt: Int, alpha: Int = 46): GradientDrawable {
    return GradientDrawable().apply {
        shape = GradientDrawable.RECTANGLE
        cornerRadius = 999f
        setColor(Color.argb(alpha, Color.red(colorInt), Color.green(colorInt), Color.blue(colorInt)))
    }
}

fun createTimetableTodoAdapterDelegate(
    onCheckClick: (ViewData) -> Unit,
    onItemClick: (ViewData) -> Unit,
    onStartTimerClick: (ViewData) -> Unit,
    onLongClick: (ViewData) -> Unit = {},
) = createRecyclerBindingAdapterDelegate<ViewData, Binding>(
    Binding::inflate,
) { binding, item, _ ->

    with(binding) {
        item as ViewData

        viewTimetableTodoAccent.setBackgroundColor(item.accentColor)
        itemTimetableTodoName.text = item.title
        itemTimetableTodoName.paintFlags = if (item.done) {
            itemTimetableTodoName.paintFlags or Paint.STRIKE_THRU_TEXT_FLAG
        } else {
            itemTimetableTodoName.paintFlags and Paint.STRIKE_THRU_TEXT_FLAG.inv()
        }

        itemTimetableTodoType.isVisible = item.subtitle.isNotEmpty()
        itemTimetableTodoType.text = item.subtitle

        itemTimetableTodoNotes.isVisible = item.notesPreview.isNotEmpty()
        itemTimetableTodoNotes.text = item.notesPreview

        val hasDate = item.dateText.isNotEmpty()
        val hasPriority = item.priority > 0 && item.priorityLabel.isNotEmpty()
        layoutTodoBadges.isVisible = hasDate || hasPriority

        itemTimetableTodoDate.isVisible = hasDate
        if (hasDate) {
            itemTimetableTodoDate.text = item.dateText
            val dateColor = when {
                item.done -> Color.parseColor("#9AA1B2")
                item.isOverdue -> Color.parseColor("#C48B8B")
                item.isDueToday -> Color.parseColor("#88ADA1")
                else -> Color.parseColor("#9AA1B2")
            }
            itemTimetableTodoDate.setTextColor(dateColor)
            itemTimetableTodoDate.background = pillBackground(dateColor)
        }

        itemTimetableTodoPriority.isVisible = hasPriority
        if (hasPriority) {
            itemTimetableTodoPriority.text = item.priorityLabel
            val prioColor = if (item.priority >= 2) {
                Color.parseColor("#C48B8B")
            } else {
                Color.parseColor("#89A7C2")
            }
            itemTimetableTodoPriority.setTextColor(prioColor)
            itemTimetableTodoPriority.background = pillBackground(prioColor)
        }

        val checked = if (item.selectionMode) item.isSelected else item.done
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
            root.alpha = if (item.done) 0.58f else 1.0f
        }

        itemTimetableTodoCheck.setOnClickListener {
            itemTimetableTodoCheck.isChecked = checked
            onCheckClick(item)
        }

        btnTimetableTodoStart.isVisible = !item.done && !item.selectionMode
        btnTimetableTodoStart.contentDescription = item.startTimerContentDescription
        btnTimetableTodoStart.background = GradientDrawable().apply {
            shape = GradientDrawable.OVAL
            setColor(Color.argb(190, 136, 173, 161))
        }
        btnTimetableTodoStart.setOnClickListener {
            onStartTimerClick(item)
        }

        root.setOnClickListener {
            if (item.selectionMode) {
                onCheckClick(item)
            } else {
                onItemClick(item)
            }
        }
        root.setOnLongClickListener {
            onLongClick(item)
            true
        }
    }
}
