package com.example.util.simpletimetracker.feature_notification.vacation

import com.example.util.simpletimetracker.core.repo.ResourceRepo
import com.example.util.simpletimetracker.domain.base.CurrentTimestampProvider
import com.example.util.simpletimetracker.domain.pomodoro.interactor.GetPomodoroSettingsInteractor
import com.example.util.simpletimetracker.domain.pomodoro.model.PomodoroCycleSettings
import com.example.util.simpletimetracker.domain.pomodoro.model.PomodoroCycleType
import com.example.util.simpletimetracker.domain.prefs.interactor.PrefsInteractor
import com.example.util.simpletimetracker.domain.record.interactor.RecordInteractor
import com.example.util.simpletimetracker.domain.record.interactor.RunningRecordInteractor
import com.example.util.simpletimetracker.domain.scheduledReminder.interactor.GetDoNotDisturbHandledScheduleInteractor
import com.example.util.simpletimetracker.feature_notification.inactivity.interactor.NotificationInactivityInteractorImpl
import com.example.util.simpletimetracker.feature_notification.inactivity.manager.NotificationInactivityManager
import com.example.util.simpletimetracker.feature_notification.inactivity.scheduler.NotificationInactivityScheduler
import com.example.util.simpletimetracker.feature_notification.pomodoro.interactor.ShowPomodoroNotificationInteractor
import com.example.util.simpletimetracker.feature_notification.pomodoro.manager.NotificationPomodoroManager
import com.example.util.simpletimetracker.feature_notification.pomodoro.mapper.NotificationPomodoroMapper
import kotlinx.coroutines.test.runTest
import org.junit.Test
import org.mockito.kotlin.any
import org.mockito.kotlin.mock
import org.mockito.kotlin.never
import org.mockito.kotlin.verify
import org.mockito.kotlin.whenever

class VacationNotificationPauseTest {

    @Test
    fun `inactivity notifications are cancelled and suppressed during vacation`() = runTest {
        val resourceRepo = mock<ResourceRepo> {
            on { getString(any()) }.thenReturn("text")
        }
        val manager = mock<NotificationInactivityManager>()
        val scheduler = mock<NotificationInactivityScheduler>()
        val prefsInteractor = mock<PrefsInteractor>()
        whenever(prefsInteractor.isVacationToday()).thenReturn(true)
        whenever(prefsInteractor.getInactivityReminderDuration()).thenReturn(600L)
        whenever(prefsInteractor.getDarkMode()).thenReturn(false)

        val recordInteractor = mock<RecordInteractor>()
        whenever(recordInteractor.getWithParams(any())).thenReturn(emptyList())
        val currentTimestampProvider = mock<CurrentTimestampProvider> {
            on { get() }.thenReturn(1_000_000L)
        }

        val interactor = NotificationInactivityInteractorImpl(
            resourceRepo = resourceRepo,
            manager = manager,
            scheduler = scheduler,
            prefsInteractor = prefsInteractor,
            runningRecordInteractor = mock<RunningRecordInteractor>(),
            recordInteractor = recordInteractor,
            currentTimestampProvider = currentTimestampProvider,
            getDoNotDisturbHandledScheduleInteractor = mock<GetDoNotDisturbHandledScheduleInteractor>(),
        )

        interactor.checkAndSchedule()
        interactor.show()

        verify(scheduler).cancelSchedule()
        verify(scheduler, never()).schedule(any())
        verify(manager).hide()
        verify(manager, never()).show(any())
    }

    @Test
    fun `pomodoro notifications are hidden and suppressed during vacation`() = runTest {
        val resourceRepo = mock<ResourceRepo> {
            on { getString(any()) }.thenReturn("Pomodoro")
        }
        val manager = mock<NotificationPomodoroManager>()
        val prefsInteractor = mock<PrefsInteractor>()
        whenever(prefsInteractor.isVacationToday()).thenReturn(true)
        whenever(prefsInteractor.getDarkMode()).thenReturn(false)
        val mapper = mock<NotificationPomodoroMapper> {
            on { mapCycleType(null as Long?) }.thenReturn(PomodoroCycleType.Focus)
            on { mapSubtitle(any(), any()) }.thenReturn("Focus")
        }
        val settingsInteractor = mock<GetPomodoroSettingsInteractor>()
        whenever(settingsInteractor.execute()).thenReturn(
            PomodoroCycleSettings(
                focusTimeMs = 1500_000L,
                breakTimeMs = 300_000L,
                longBreakTimeMs = 900_000L,
                periodsUntilLongBreak = 4L,
            ),
        )

        val interactor = ShowPomodoroNotificationInteractor(
            resourceRepo = resourceRepo,
            manager = manager,
            prefsInteractor = prefsInteractor,
            mapper = mapper,
            getPomodoroSettingsInteractor = settingsInteractor,
        )

        interactor.show(null)
        verify(manager).hide()
        verify(manager, never()).show(any())

        whenever(prefsInteractor.isVacationToday()).thenReturn(false)
        interactor.show(null)
        verify(manager).show(any())
    }
}
