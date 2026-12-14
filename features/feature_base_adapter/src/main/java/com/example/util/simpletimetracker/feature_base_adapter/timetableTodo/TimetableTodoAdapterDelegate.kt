package com.example.util.simpletimetracker.feature_base_adapter.timetableTodo

import android.graphics.Color
import android.graphics.Paint
import android.graphics.drawable.GradientDrawable
import androidx.core.view.isVisible
import com.example.util.simpletimetracker.feature_base_adapter.createRecyclerBindingAdapterDelegate
import com.example.util.simpletimetracker.feature_base_adapter.databinding.ItemTimetableTodoLayoutBinding as Binding
import com.example.util.simpletimetracker.feature_base_adapter.timetableTodo.TimetableTodoViewData as ViewData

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
        root.alpha = if (item.done) 0.58f else 1.0f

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

        itemTimetableTodoCheck.isChecked = item.done
        itemTimetableTodoCheck.jumpDrawablesToCurrentState()
        itemTimetableTodoCheck.setOnClickListener {
            itemTimetableTodoCheck.isChecked = item.done
            onCheckClick(item)
        }

        btnTimetableTodoStart.isVisible = !item.done
        btnTimetableTodoStart.contentDescription = item.startTimerContentDescription
        btnTimetableTodoStart.background = GradientDrawable().apply {
            shape = GradientDrawable.OVAL
            setColor(Color.argb(190, 136, 173, 161))
        }
        btnTimetableTodoStart.setOnClickListener {
            onStartTimerClick(item)
        }

        root.setOnClickListener { onItemClick(item) }
    }
}
