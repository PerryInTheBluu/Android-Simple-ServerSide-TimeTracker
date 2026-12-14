package com.example.util.simpletimetracker.domain.notifications.interactor

import com.example.util.simpletimetracker.domain.audio.interactor.StudyAudioAttenuationInteractor
import com.example.util.simpletimetracker.domain.category.interactor.RecordTypeCategoryInteractor
import com.example.util.simpletimetracker.domain.prefs.interactor.PrefsInteractor
import com.example.util.simpletimetracker.domain.record.interactor.RunningRecordInteractor
import com.example.util.simpletimetracker.domain.record.interactor.UpdateRunningRecordsInteractor
import com.example.util.simpletimetracker.domain.timetable.notification.TimetableNotificationInteractor
import com.example.util.simpletimetracker.domain.wear.WearInteractor
import com.example.util.simpletimetracker.domain.widget.interactor.WidgetInteractor
import com.example.util.simpletimetracker.domain.widget.model.WidgetType
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeoutOrNull
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.mockito.Mockito.mock
import org.mockito.Mockito.verify

class UpdateExternalViewsInteractorTest {

    private val recordTypeCategoryInteractor: RecordTypeCategoryInteractor = mock()
    private val runningRecordInteractor: RunningRecordInteractor = mock()
    private val notificationTypeInteractor: NotificationTypeInteractor = mock()
    private val notificationActivitySwitchInteractor: NotificationActivitySwitchInteractor = mock()
    private val notificationInactivityInteractor: NotificationInactivityInteractor = mock()
    private val notificationActivityInteractor: NotificationActivityInteractor = mock()
    private val notificationGoalTimeInteractor: NotificationGoalTimeInteractor = mock()
    private val scheduledReminderNotificationInteractor: ScheduledReminderNotificationInteractor = mock()
    private val timetableNotificationInteractor: TimetableNotificationInteractor = mock()
    private val widgetInteractor: WidgetInteractor = mock()
    private val wearInteractor: WearInteractor = mock()
    private val prefsInteractor: PrefsInteractor = mock()
    private val studyAudioAttenuationInteractor: StudyAudioAttenuationInteractor = mock()

    private val subject = UpdateExternalViewsInteractor(
        recordTypeCategoryInteractor = recordTypeCategoryInteractor,
        runningRecordInteractor = runningRecordInteractor,
        notificationTypeInteractor = notificationTypeInteractor,
        notificationActivitySwitchInteractor = notificationActivitySwitchInteractor,
        notificationInactivityInteractor = notificationInactivityInteractor,
        notificationActivityInteractor = notificationActivityInteractor,
        notificationGoalTimeInteractor = notificationGoalTimeInteractor,
        scheduledReminderNotificationInteractor = scheduledReminderNotificationInteractor,
        timetableNotificationInteractor = timetableNotificationInteractor,
        widgetInteractor = widgetInteractor,
        wearInteractor = wearInteractor,
        prefsInteractor = prefsInteractor,
        studyAudioAttenuationInteractor = studyAudioAttenuationInteractor,
    )

    @Test
    fun `onSyncDataChanged refreshes notifications and widgets without publishing data bus`() = runBlocking {
        val busEvent = async {
            withTimeoutOrNull(100) { LocalDataChangedBus.events.first() }
        }

        subject.onSyncDataChanged()

        verify(notificationTypeInteractor).updateNotifications()
        verify(notificationActivitySwitchInteractor).updateNotification()
        verify(widgetInteractor).updateWidgets(WidgetType.STATISTICS_CHART)
        verify(widgetInteractor).updateWidgets(WidgetType.RECORD_TYPE)
        verify(widgetInteractor).updateWidgets(WidgetType.UNIVERSAL)
        verify(widgetInteractor).updateWidgets(WidgetType.GRID)
        verify(wearInteractor).update()
        assertNull(busEvent.await())
    }

    @Test
    fun `onAppVisible refreshes notifications and widgets without publishing data bus`() = runBlocking {
        val busEvent = async {
            withTimeoutOrNull(100) { LocalDataChangedBus.events.first() }
        }

        subject.onAppVisible()

        verify(notificationTypeInteractor).updateNotifications()
        verify(notificationActivitySwitchInteractor).updateNotification()
        verify(widgetInteractor).updateWidgets(WidgetType.RECORD_TYPE)
        verify(widgetInteractor).updateWidgets(WidgetType.UNIVERSAL)
        verify(widgetInteractor).updateWidgets(WidgetType.GRID)
        verify(widgetInteractor).updateWidgets(WidgetType.STATISTICS_CHART)
        assertNull(busEvent.await())
    }

    @Test
    fun `running record update defaults updateTotalDuration to false and supports true`() {
        val defaultUpdate = UpdateRunningRecordsInteractor.Update(
            id = 1L,
            timer = "00:10:00",
            timerTotal = "01:00:00",
            goalTimes = emptyList(),
            additionalData = null,
        )
        val tickUpdate = defaultUpdate.copy(updateTotalDuration = true)

        assertFalse(defaultUpdate.updateTotalDuration)
        assertTrue(tickUpdate.updateTotalDuration)
        assertEquals(defaultUpdate.timerTotal, tickUpdate.timerTotal)
    }
}
