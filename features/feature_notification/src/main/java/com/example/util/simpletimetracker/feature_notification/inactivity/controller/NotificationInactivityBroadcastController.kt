package com.example.util.simpletimetracker.feature_notification.inactivity.controller

import com.example.util.simpletimetracker.core.mapper.TimeMapper
import com.example.util.simpletimetracker.domain.base.CurrentTimestampProvider
import com.example.util.simpletimetracker.domain.notifications.interactor.NotificationInactivityInteractor
import com.example.util.simpletimetracker.domain.notifications.interactor.RemoteRunningCheckInteractor
import com.example.util.simpletimetracker.domain.prefs.interactor.PrefsInteractor
import com.example.util.simpletimetracker.domain.record.interactor.RecordInteractor
import com.example.util.simpletimetracker.domain.record.interactor.RunningRecordInteractor
import com.example.util.simpletimetracker.domain.record.model.Range
import java.util.Calendar
import javax.inject.Inject

class NotificationInactivityBroadcastController @Inject constructor(
    private val prefsInteractor: PrefsInteractor,
    private val notificationInactivityInteractor: NotificationInactivityInteractor,
    private val runningRecordInteractor: RunningRecordInteractor,
    private val recordInteractor: RecordInteractor,
    private val currentTimestampProvider: CurrentTimestampProvider,
    private val remoteRunningCheckInteractor: RemoteRunningCheckInteractor,
    private val timeMapper: TimeMapper,
) {

    suspend fun onInactivityReminder() {
        // Fast local check first: zero network or battery cost if a timer already runs locally.
        if (runningRecordInteractor.getAll().isNotEmpty()) {
            return
        }
        // Skip inactivity alerts while covered by a fixed-duration record (e.g. a lecture).
        val now = currentTimestampProvider.get()
        val hasActiveFixedRecord = recordInteractor
            .getWithParams(RecordInteractor.GetParam.FromRange(Range(now, now + 1L)))
            .any { it.timeStarted <= now && it.timeEnded > now }
        if (hasActiveFixedRecord) {
            notificationInactivityInteractor.cancel()
            notificationInactivityInteractor.checkAndSchedule()
            return
        }
        val currentDayOfWeek = Calendar.getInstance()
            .get(Calendar.DAY_OF_WEEK)
            .let(timeMapper::toDayOfWeek)
        if (currentDayOfWeek in prefsInteractor.getInactivityReminderDaysOfWeek()) {
            // Lightweight server check (3s timeout, skipped offline) before alerting the user.
            if (remoteRunningCheckInteractor.isRunningRemotely()) {
                return
            }
            notificationInactivityInteractor.show()
        }
        checkAndSchedule()
    }

    suspend fun onBootCompleted() {
        checkAndSchedule()
    }

    private suspend fun checkAndSchedule() {
        if (prefsInteractor.getInactivityReminderRecurrent()) {
            notificationInactivityInteractor.checkAndSchedule()
        }
    }
}