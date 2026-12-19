package com.example.util.simpletimetracker.feature_notification.inactivity.interactor

import com.example.util.simpletimetracker.core.repo.ResourceRepo
import com.example.util.simpletimetracker.domain.base.CurrentTimestampProvider
import com.example.util.simpletimetracker.domain.notifications.interactor.NotificationInactivityInteractor
import com.example.util.simpletimetracker.domain.prefs.interactor.PrefsInteractor
import com.example.util.simpletimetracker.domain.record.interactor.RecordInteractor
import com.example.util.simpletimetracker.domain.record.interactor.RunningRecordInteractor
import com.example.util.simpletimetracker.domain.record.model.Range
import com.example.util.simpletimetracker.domain.scheduledReminder.interactor.GetDoNotDisturbHandledScheduleInteractor
import com.example.util.simpletimetracker.feature_notification.R
import com.example.util.simpletimetracker.feature_notification.inactivity.manager.NotificationInactivityManager
import com.example.util.simpletimetracker.feature_notification.inactivity.manager.NotificationInactivityParams
import com.example.util.simpletimetracker.feature_notification.inactivity.scheduler.NotificationInactivityScheduler
import javax.inject.Inject

class NotificationInactivityInteractorImpl @Inject constructor(
    private val resourceRepo: ResourceRepo,
    private val manager: NotificationInactivityManager,
    private val scheduler: NotificationInactivityScheduler,
    private val prefsInteractor: PrefsInteractor,
    private val runningRecordInteractor: RunningRecordInteractor,
    private val recordInteractor: RecordInteractor,
    private val currentTimestampProvider: CurrentTimestampProvider,
    private val getDoNotDisturbHandledScheduleInteractor: GetDoNotDisturbHandledScheduleInteractor,
) : NotificationInactivityInteractor {

    override suspend fun checkAndSchedule() {
        if (prefsInteractor.isVacationToday()) {
            cancel()
            return
        }
        val durationSeconds = prefsInteractor.getInactivityReminderDuration()
            .takeIf { runningRecordInteractor.getAll().isEmpty() }
            ?: return
        val now = currentTimestampProvider.get()
        val activeRecordEnd = getActiveRecordEndTimestamp(now)
        if (activeRecordEnd != null) {
            manager.hide()
        }
        getDoNotDisturbHandledScheduleInteractor.execute(
            reminderDurationSeconds = durationSeconds,
            dndStart = prefsInteractor.getInactivityReminderDoNotDisturbStart(),
            dndEnd = prefsInteractor.getInactivityReminderDoNotDisturbEnd(),
            activeDaysOfWeek = prefsInteractor.getInactivityReminderDaysOfWeek(),
            nowTimestamp = activeRecordEnd ?: now,
        )?.let(scheduler::schedule)
    }

    override suspend fun checkAndRescheduleIfCovered() {
        if (prefsInteractor.isVacationToday()) {
            cancel()
            return
        }
        if (runningRecordInteractor.getAll().isNotEmpty()) return
        val now = currentTimestampProvider.get()
        if (getActiveRecordEndTimestamp(now) != null) {
            cancel()
            checkAndSchedule()
        }
    }

    override fun cancel() {
        scheduler.cancelSchedule()
        manager.hide()
    }

    override suspend fun show() {
        if (prefsInteractor.isVacationToday()) return
        if (getActiveRecordEndTimestamp(currentTimestampProvider.get()) != null) return
        NotificationInactivityParams(
            title = resourceRepo.getString(R.string.notification_inactivity_title),
            subtitle = resourceRepo.getString(R.string.notification_inactivity_text),
            isDarkTheme = prefsInteractor.getDarkMode(),
        ).let(manager::show)
    }

    private suspend fun getActiveRecordEndTimestamp(now: Long): Long? {
        return recordInteractor.getWithParams(RecordInteractor.GetParam.FromRange(Range(now, now + 1L)))
            .filter { it.timeStarted <= now && it.timeEnded > now }
            .maxOfOrNull { it.timeEnded }
    }
}