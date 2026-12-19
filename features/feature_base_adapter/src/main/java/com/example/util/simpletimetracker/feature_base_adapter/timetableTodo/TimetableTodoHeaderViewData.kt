package com.example.util.simpletimetracker.feature_base_adapter.timetableTodo

import com.example.util.simpletimetracker.feature_base_adapter.ViewHolderType

data class TimetableTodoHeaderViewData(
    val sectionKey: String,
    val title: String,
    val count: Int,
) : ViewHolderType {

    override fun getUniqueId(): Long = sectionKey.hashCode().toLong()

    override fun isValidType(other: ViewHolderType): Boolean = other is TimetableTodoHeaderViewData
}
