package com.example.util.simpletimetracker.feature_base_adapter.timetableTodo

import com.example.util.simpletimetracker.feature_base_adapter.ViewHolderType

data class TimetableTodoViewData(
    val id: Long,
    val title: String,
    val subtitle: String,
    val notesPreview: String,
    val dateText: String,
    val isOverdue: Boolean,
    val isDueToday: Boolean,
    val priority: Int,
    val priorityLabel: String,
    val accentColor: Int,
    val done: Boolean,
    val startTimerContentDescription: String,
    val selectionMode: Boolean = false,
    val isSelected: Boolean = false,
) : ViewHolderType {

    override fun getUniqueId(): Long = id

    override fun isValidType(other: ViewHolderType): Boolean = other is TimetableTodoViewData
}
