package com.example.util.simpletimetracker.feature_notification.inactivity

import com.example.util.simpletimetracker.core.mapper.TimeMapper
import com.example.util.simpletimetracker.core.repo.ResourceRepo
import com.example.util.simpletimetracker.domain.base.CurrentTimestampProvider
import com.example.util.simpletimetracker.domain.daysOfWeek.model.DayOfWeek
import com.example.util.simpletimetracker.domain.notifications.interactor.NotificationInactivityInteractor
import com.example.util.simpletimetracker.domain.notifications.interactor.RemoteRunningCheckInteractor
import com.example.util.simpletimetracker.domain.prefs.interactor.PrefsInteractor
import com.example.util.simpletimetracker.domain.record.interactor.RecordInteractor
import com.example.util.simpletimetracker.domain.record.interactor.RunningRecordInteractor
import com.example.util.simpletimetracker.domain.record.model.Record
import com.example.util.simpletimetracker.domain.scheduledReminder.interactor.GetDoNotDisturbHandledScheduleInteractor
import com.example.util.simpletimetracker.domain.utils.LocalDateMapper
import com.example.util.simpletimetracker.feature_notification.inactivity.controller.NotificationInactivityBroadcastController
import com.example.util.simpletimetracker.feature_notification.inactivity.interactor.NotificationInactivityInteractorImpl
import com.example.util.simpletimetracker.feature_notification.inactivity.manager.NotificationInactivityManager
import com.example.util.simpletimetracker.feature_notification.inactivity.scheduler.NotificationInactivityScheduler
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.runTest
import org.junit.Test
import org.mockito.kotlin.any
import org.mockito.kotlin.mock
import org.mockito.kotlin.never
import org.mockito.kotlin.verify
import org.mockito.kotlin.whenever

class FixedDurationInactivitySuppressionTest {

    private fun buildPrefs(reminderSeconds: Long = 900L): PrefsInteractor {
        return mock<PrefsInteractor>().also { prefs ->
            runBlocking {
                whenever(prefs.isVacationToday()).thenReturn(false)
                whenever(prefs.getInactivityReminderDuration()).thenReturn(reminderSeconds)
                whenever(prefs.getInactivityReminderDoNotDisturbStart()).thenReturn(0L)
                whenever(prefs.getInactivityReminderDoNotDisturbEnd()).thenReturn(0L)
                whenever(prefs.getInactivityReminderDaysOfWeek()).thenReturn(DayOfWeek.entries.toSet())
                whenever(prefs.getInactivityReminderRecurrent()).thenReturn(true)
                whenever(prefs.getDarkMode()).thenReturn(false)
            }
        }
    }

    @Test
    fun `checkAndSchedule postpones inactivity alarm until after fixed duration record ends`() = runTest {
        val now = 1_700_000_000_000L
        val recordEnd = now + 5_400_000L // +90 minutes (e.g. Vorlesung)
        val reminderSec = 900L
        val manager = mock<NotificationInactivityManager>()
        val scheduler = mock<NotificationInactivityScheduler>()
        val recordInteractor = mock<RecordInteractor>()
        whenever(recordInteractor.getWithParams(any())).thenReturn(
            listOf(
                Record(
                    id = 1L,
                    typeId = 10L,
                    timeStarted = now - 60_000L,
                    timeEnded = recordEnd,
                    comment = "",
                    tags = emptyList(),
                ),
            ),
        )
        val runningRecordInteractor = mock<RunningRecordInteractor>()
        whenever(runningRecordInteractor.getAll()).thenReturn(emptyList())
        val clock = mock<CurrentTimestampProvider> {
            on { get() }.thenReturn(now)
        }
        val dndInteractor = GetDoNotDisturbHandledScheduleInteractor(LocalDateMapper())
        val interactor = NotificationInactivityInteractorImpl(
            resourceRepo = mock<ResourceRepo> { on { getString(any()) }.thenReturn("text") },
            manager = manager,
            scheduler = scheduler,
            prefsInteractor = buildPrefs(reminderSec),
            runningRecordInteractor = runningRecordInteractor,
            recordInteractor = recordInteractor,
            currentTimestampProvider = clock,
            getDoNotDisturbHandledScheduleInteractor = dndInteractor,
        )

        interactor.checkAndSchedule()

        verify(manager).hide()
        verify(scheduler).schedule(recordEnd + reminderSec * 1000L)
    }

    @Test
    fun `show suppresses notification while covered and displays after record ends`() = runTest {
        val start = 1_700_000_000_000L
        val end = start + 5_400_000L
        var now = start + 600_000L
        val record = Record(
            id = 1L,
            typeId = 10L,
            timeStarted = start,
            timeEnded = end,
            comment = "",
            tags = emptyList(),
        )
        val manager = mock<NotificationInactivityManager>()
        val scheduler = mock<NotificationInactivityScheduler>()
        val recordInteractor = mock<RecordInteractor>()
        whenever(recordInteractor.getWithParams(any())).thenAnswer {
            listOf(record).filter { it.timeStarted < (now + 1L) && it.timeEnded > now }
        }
        val runningRecordInteractor = mock<RunningRecordInteractor>()
        whenever(runningRecordInteractor.getAll()).thenReturn(emptyList())
        val clock = mock<CurrentTimestampProvider> {
            on { get() }.thenAnswer { now }
        }
        val interactor = NotificationInactivityInteractorImpl(
            resourceRepo = mock<ResourceRepo> { on { getString(any()) }.thenReturn("text") },
            manager = manager,
            scheduler = scheduler,
            prefsInteractor = buildPrefs(900L),
            runningRecordInteractor = runningRecordInteractor,
            recordInteractor = recordInteractor,
            currentTimestampProvider = clock,
            getDoNotDisturbHandledScheduleInteractor = GetDoNotDisturbHandledScheduleInteractor(LocalDateMapper()),
        )

        interactor.show()
        verify(manager, never()).show(any())

        now = end
        interactor.checkAndSchedule()
        verify(scheduler).schedule(end + 900_000L)
        interactor.show()
        verify(manager).show(any())
    }

    @Test
    fun `broadcast controller suppresses alert and skips remote check during fixed duration record`() = runTest {
        val now = 1_700_000_000_000L
        val recordInteractor = mock<RecordInteractor>()
        whenever(recordInteractor.getWithParams(any())).thenReturn(
            listOf(
                Record(
                    id = 2L,
                    typeId = 10L,
                    timeStarted = now - 300_000L,
                    timeEnded = now + 3_000_000L,
                    comment = "",
                    tags = emptyList(),
                ),
            ),
        )
        val runningRecordInteractor = mock<RunningRecordInteractor>()
        whenever(runningRecordInteractor.getAll()).thenReturn(emptyList())
        val notificationInactivityInteractor = mock<NotificationInactivityInteractor>()
        val remoteRunningCheckInteractor = mock<RemoteRunningCheckInteractor>()
        val controller = NotificationInactivityBroadcastController(
            prefsInteractor = buildPrefs(900L),
            notificationInactivityInteractor = notificationInactivityInteractor,
            runningRecordInteractor = runningRecordInteractor,
            recordInteractor = recordInteractor,
            currentTimestampProvider = mock<CurrentTimestampProvider> { on { get() }.thenReturn(now) },
            remoteRunningCheckInteractor = remoteRunningCheckInteractor,
            timeMapper = mock<TimeMapper> { on { toDayOfWeek(any()) }.thenReturn(DayOfWeek.MONDAY) },
        )

        controller.onInactivityReminder()

        verify(notificationInactivityInteractor).cancel()
        verify(notificationInactivityInteractor).checkAndSchedule()
        verify(notificationInactivityInteractor, never()).show()
        verify(remoteRunningCheckInteractor, never()).isRunningRemotely()
    }
}
