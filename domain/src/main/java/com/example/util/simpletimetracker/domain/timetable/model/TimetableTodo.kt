package com.example.util.simpletimetracker.domain.timetable.model

/**
 * A todo attached to a timetable event or standalone general task.
 * Preparation todos are queried automatically before lectures and
 * exercises, follow up todos after lectures.
 */
data class TimetableTodo(
    val id: Long = 0,
    val eventId: Long = NO_EVENT_ID,
    // The date the todo belongs to, as yyyy-MM-dd; null means no due date.
    val date: String?,
    val text: String,
    val done: Boolean,
    val type: Type,
    val priority: Int = PRIORITY_NORMAL,
    val notes: String = "",
    val activityTypeId: Long? = null,
) {

    enum class Type {
        PREPARATION,
        FOLLOW_UP,
        GENERAL,
    }

    companion object {
        const val NO_EVENT_ID: Long = 0L
        const val PRIORITY_NORMAL = 0
        const val PRIORITY_HIGH = 1
        const val PRIORITY_URGENT = 2
    }
}
