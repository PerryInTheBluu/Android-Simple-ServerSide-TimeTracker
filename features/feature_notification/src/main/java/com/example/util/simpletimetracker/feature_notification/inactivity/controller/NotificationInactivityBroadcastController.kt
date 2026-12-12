package com.example.util.simpletimetracker.feature_notification.inactivity.controller

import com.example.util.simpletimetracker.core.mapper.TimeMapper
import com.example.util.simpletimetracker.domain.notifications.interactor.NotificationInactivityInteractor
import com.example.util.simpletimetracker.domain.notifications.interactor.RemoteRunningCheckInteractor
import com.example.util.simpletimetracker.domain.prefs.interactor.PrefsInteractor
import com.example.util.simpletimetracker.domain.record.interactor.RunningRecordInteractor
import java.util.Calendar
import javax.inject.Inject

class NotificationInactivityBroadcastController @Inject constructor(
    private val prefsInteractor: PrefsInteractor,
    private val notificationInactivityInteractor: NotificationInactivityInteractor,
    private val runningRecordInteractor: RunningRecordInteractor,
    private val remoteRunningCheckInteractor: RemoteRunningCheckInteractor,
    private val timeMapper: TimeMapper,
) {

    suspend fun onInactivityReminder() {
        // Fast local check first: zero network or battery cost if a timer already runs locally.
        if (runningRecordInteractor.getAll().isNotEmpty()) {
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