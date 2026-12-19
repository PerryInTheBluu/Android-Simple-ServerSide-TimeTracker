package com.example.util.simpletimetracker.feature_base_adapter.timetableTodo

import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import com.example.util.simpletimetracker.feature_base_adapter.createRecyclerBindingAdapterDelegate
import com.example.util.simpletimetracker.feature_base_adapter.databinding.ItemTimetableTodoHeaderLayoutBinding as Binding
import com.example.util.simpletimetracker.feature_base_adapter.timetableTodo.TimetableTodoHeaderViewData as ViewData

fun createTimetableTodoHeaderAdapterDelegate() =
    createRecyclerBindingAdapterDelegate<ViewData, Binding>(
        Binding::inflate,
    ) { binding, item, _ ->
        with(binding) {
            item as ViewData
            tvTodoHeaderTitle.text = item.title
            tvTodoHeaderCount.text = item.count.toString()
            val bg = GradientDrawable().apply {
                shape = GradientDrawable.RECTANGLE
                cornerRadius = 999f
                setColor(Color.argb(38, 154, 161, 178))
            }
            tvTodoHeaderCount.background = bg
        }
    }
