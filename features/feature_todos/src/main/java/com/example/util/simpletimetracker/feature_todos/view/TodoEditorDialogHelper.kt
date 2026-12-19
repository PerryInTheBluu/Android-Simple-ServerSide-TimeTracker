package com.example.util.simpletimetracker.feature_todos.view

import android.app.DatePickerDialog
import android.content.Context
import android.text.InputType
import android.view.View
import android.widget.AdapterView
import android.widget.ArrayAdapter
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Spinner
import android.widget.TextView
import androidx.appcompat.app.AlertDialog
import com.example.util.simpletimetracker.core.R
import com.example.util.simpletimetracker.domain.recordType.model.RecordType
import com.example.util.simpletimetracker.domain.timetable.model.TimetableEvent
import com.example.util.simpletimetracker.domain.timetable.model.TimetableTodo
import com.example.util.simpletimetracker.feature_todos.viewModel.TodosViewModel.ActivityPickerPayload
import com.example.util.simpletimetracker.feature_todos.viewModel.TodosViewModel.EditorPayload
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.Locale

internal object TodoEditorDialogHelper {

    fun showEditor(
        context: Context,
        payload: EditorPayload,
        onSave: (TimetableTodo) -> Unit,
        onDelete: (Long) -> Unit,
    ) {
        val todo = payload.todo
        val isNew = todo.id == 0L
        val dp = { v: Int -> (v * context.resources.displayMetrics.density).toInt() }

        val container = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20), dp(12), dp(20), dp(4))
        }

        fun label(resId: Int) = TextView(context).apply {
            setText(resId)
            textSize = 12f
            setPadding(0, dp(10), 0, dp(4))
        }

        val etTitle = EditText(context).apply {
            setText(todo.text)
            setHint(R.string.todos_add_hint)
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
            maxLines = 2
        }
        container.addView(etTitle)

        val etNotes = EditText(context).apply {
            setText(todo.notes)
            setHint(R.string.todos_notes_hint)
            inputType = InputType.TYPE_CLASS_TEXT or
                InputType.TYPE_TEXT_FLAG_CAP_SENTENCES or
                InputType.TYPE_TEXT_FLAG_MULTI_LINE
            minLines = 2
            maxLines = 4
        }
        container.addView(etNotes)

        // Type & Priority row
        val typeOptions = listOf(
            TimetableTodo.Type.GENERAL to context.getString(R.string.timetable_todo_general),
            TimetableTodo.Type.PREPARATION to context.getString(R.string.timetable_todo_preparation),
            TimetableTodo.Type.FOLLOW_UP to context.getString(R.string.timetable_todo_follow_up),
        )
        val priorityOptions = listOf(
            TimetableTodo.PRIORITY_NORMAL to context.getString(R.string.todos_priority_normal),
            TimetableTodo.PRIORITY_HIGH to context.getString(R.string.todos_priority_high),
            TimetableTodo.PRIORITY_URGENT to context.getString(R.string.todos_priority_urgent),
        )

        val typeSpinner = Spinner(context).apply {
            adapter = ArrayAdapter(
                context,
                android.R.layout.simple_spinner_dropdown_item,
                typeOptions.map { it.second },
            )
            setSelection(typeOptions.indexOfFirst { it.first == todo.type }.coerceAtLeast(0))
        }
        val prioritySpinner = Spinner(context).apply {
            adapter = ArrayAdapter(
                context,
                android.R.layout.simple_spinner_dropdown_item,
                priorityOptions.map { it.second },
            )
            setSelection(priorityOptions.indexOfFirst { it.first == todo.priority }.coerceAtLeast(0))
        }
        container.addView(label(R.string.todos_type_label))
        container.addView(typeSpinner)
        container.addView(label(R.string.todos_priority_label))
        container.addView(prioritySpinner)

        // Due date section with quick actions + DatePickerDialog
        var selectedDate: String? = todo.date?.takeIf { it.isNotBlank() }
        val tvDuePreview = TextView(context).apply {
            textSize = 14f
            setPadding(0, dp(2), 0, dp(6))
        }
        fun refreshDatePreview() {
            tvDuePreview.text = selectedDate?.let {
                runCatching {
                    LocalDate.parse(it).format(DateTimeFormatter.ofPattern("EE, dd.MM.yyyy", Locale.getDefault()))
                }.getOrDefault(it)
            } ?: context.getString(R.string.todos_date_none)
        }
        refreshDatePreview()

        fun quickDateButton(textRes: Int, onClick: () -> Unit): Button = Button(context).apply {
            setText(textRes)
            textSize = 11f
            isAllCaps = false
            setPadding(dp(8), dp(2), dp(8), dp(2))
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                dp(36),
            ).apply {
                marginEnd = dp(4)
            }
            setOnClickListener {
                onClick()
                refreshDatePreview()
            }
        }

        val dateButtonsRow1 = LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            addView(quickDateButton(R.string.todos_date_today) { selectedDate = LocalDate.now().toString() })
            addView(quickDateButton(R.string.todos_date_tomorrow) { selectedDate = LocalDate.now().plusDays(1).toString() })
            addView(quickDateButton(R.string.todos_date_next_week) { selectedDate = LocalDate.now().plusDays(7).toString() })
        }
        val dateButtonsRow2 = LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            addView(
                quickDateButton(R.string.todos_date_pick) {
                    val base = selectedDate?.let { runCatching { LocalDate.parse(it) }.getOrNull() } ?: LocalDate.now()
                    DatePickerDialog(
                        context,
                        { _, y, m, d ->
                            selectedDate = LocalDate.of(y, m + 1, d).toString()
                            refreshDatePreview()
                        },
                        base.year,
                        base.monthValue - 1,
                        base.dayOfMonth,
                    ).show()
                },
            )
            addView(quickDateButton(R.string.todos_date_none) { selectedDate = null })
        }
        container.addView(label(R.string.todos_due_date_label))
        container.addView(tvDuePreview)
        container.addView(dateButtonsRow1)
        container.addView(dateButtonsRow2)

        // Event spinner + Activity spinner
        val eventOptions: List<TimetableEvent?> = listOf(null) + payload.events
        val eventLabels = eventOptions.map { ev ->
            ev?.name ?: context.getString(R.string.todos_subject_general)
        }
        val eventSpinner = Spinner(context).apply {
            adapter = ArrayAdapter(context, android.R.layout.simple_spinner_dropdown_item, eventLabels)
            setSelection(eventOptions.indexOfFirst { it?.id == todo.eventId }.coerceAtLeast(0))
        }

        val activityOptions: List<RecordType?> = listOf(null) + payload.activities
        val activityLabels = activityOptions.map { act ->
            act?.name ?: context.getString(R.string.todos_activity_none)
        }
        val activitySpinner = Spinner(context).apply {
            adapter = ArrayAdapter(context, android.R.layout.simple_spinner_dropdown_item, activityLabels)
            setSelection(activityOptions.indexOfFirst { it?.id == todo.activityTypeId }.coerceAtLeast(0))
        }

        eventSpinner.onItemSelectedListener = object : AdapterView.OnItemSelectedListener {
            private var initialized = false
            override fun onItemSelected(parent: AdapterView<*>?, view: View?, position: Int, id: Long) {
                if (!initialized) {
                    initialized = true
                    return
                }
                val chosenEvent = eventOptions.getOrNull(position) ?: return
                val linkedActId = chosenEvent.activityTypeId ?: return
                val actIdx = activityOptions.indexOfFirst { it?.id == linkedActId }
                if (actIdx > 0 && activitySpinner.selectedItemPosition == 0) {
                    activitySpinner.setSelection(actIdx)
                }
            }

            override fun onNothingSelected(parent: AdapterView<*>?) = Unit
        }

        container.addView(label(R.string.todos_subject_label))
        container.addView(eventSpinner)
        container.addView(label(R.string.todos_activity_label))
        container.addView(activitySpinner)

        val scroll = ScrollView(context).apply { addView(container) }
        val builder = AlertDialog.Builder(context)
            .setTitle(if (isNew) R.string.todos_add_title else R.string.todos_edit_title)
            .setView(scroll)
            .setPositiveButton(R.string.todos_save) { _, _ ->
                val title = etTitle.text.toString().trim()
                if (title.isEmpty()) return@setPositiveButton
                val selectedEvent = eventOptions.getOrNull(eventSpinner.selectedItemPosition)
                val selectedActivity = activityOptions.getOrNull(activitySpinner.selectedItemPosition)
                val selectedType = typeOptions.getOrNull(typeSpinner.selectedItemPosition)?.first
                    ?: TimetableTodo.Type.GENERAL
                val selectedPriority = priorityOptions.getOrNull(prioritySpinner.selectedItemPosition)?.first
                    ?: TimetableTodo.PRIORITY_NORMAL
                onSave(
                    todo.copy(
                        eventId = selectedEvent?.id ?: 0L,
                        date = selectedDate,
                        text = title,
                        notes = etNotes.text.toString().trim(),
                        type = selectedType,
                        priority = selectedPriority,
                        activityTypeId = selectedActivity?.id,
                    ),
                )
            }
            .setNegativeButton(R.string.todos_cancel, null)

        if (!isNew) {
            builder.setNeutralButton(R.string.todos_delete) { _, _ ->
                onDelete(todo.id)
            }
        }
        builder.show()
    }

    fun showActivityPicker(
        context: Context,
        payload: ActivityPickerPayload,
        onPicked: (Long) -> Unit,
    ) {
        val names = payload.activities.map { it.name }.toTypedArray()
        AlertDialog.Builder(context)
            .setTitle(R.string.todos_pick_activity_title)
            .setItems(names) { _, which ->
                val picked = payload.activities.getOrNull(which) ?: return@setItems
                onPicked(picked.id)
            }
            .setNegativeButton(R.string.todos_cancel, null)
            .show()
    }
}
