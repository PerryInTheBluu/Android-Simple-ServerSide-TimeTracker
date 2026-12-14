package com.example.util.simpletimetracker.domain.recordType.interactor

import com.example.util.simpletimetracker.domain.color.model.AppColor
import com.example.util.simpletimetracker.domain.notifications.interactor.UpdateExternalViewsInteractor
import com.example.util.simpletimetracker.domain.record.interactor.RemoveRunningRecordMediator
import com.example.util.simpletimetracker.domain.record.interactor.RunningRecordInteractor
import com.example.util.simpletimetracker.domain.record.model.RecordBase
import com.example.util.simpletimetracker.domain.record.model.RunningRecord
import com.example.util.simpletimetracker.domain.recordType.model.RecordType
import kotlinx.coroutines.runBlocking
import org.junit.Before
import org.junit.Test
import org.mockito.Mockito.mock
import org.mockito.Mockito.never
import org.mockito.Mockito.verify
import org.mockito.Mockito.`when`
import org.mockito.kotlin.any

class PendingRecordTypeDeleteInteractorTest {

    private lateinit var recordTypeInteractor: RecordTypeInteractor
    private lateinit var runningRecordInteractor: RunningRecordInteractor
    private lateinit var removeRunningRecordMediator: RemoveRunningRecordMediator
    private lateinit var removeRecordTypeMediator: RemoveRecordTypeMediator
    private lateinit var externalViewsInteractor: UpdateExternalViewsInteractor
    private lateinit var subject: PendingRecordTypeDeleteInteractor

    @Before
    fun setup() {
        recordTypeInteractor = mock()
        runningRecordInteractor = mock()
        removeRunningRecordMediator = mock()
        removeRecordTypeMediator = mock()
        externalViewsInteractor = mock()
        subject = PendingRecordTypeDeleteInteractor(
            recordTypeInteractor = recordTypeInteractor,
            runningRecordInteractor = runningRecordInteractor,
            removeRunningRecordMediator = removeRunningRecordMediator,
            removeRecordTypeMediator = removeRecordTypeMediator,
            externalViewsInteractor = externalViewsInteractor,
        )
    }

    @Test
    fun `scheduleDelete followed by commitDeleteNow permanently removes hidden activity`(): Unit = runBlocking {
        val typeId = 42L
        `when`(runningRecordInteractor.get(typeId)).thenReturn(null)
        `when`(recordTypeInteractor.get(typeId)).thenReturn(archivedType(typeId))

        subject.scheduleDelete(typeId)

        verify(recordTypeInteractor).archive(typeId)
        verify(externalViewsInteractor).onTypeArchive()
        verify(removeRecordTypeMediator, never()).remove(any(), any())

        subject.commitDeleteNow(typeId)

        verify(removeRunningRecordMediator).remove(typeId)
        verify(removeRecordTypeMediator).remove(typeId, fromArchive = false)

        // Subsequent undo after commit must be a no-op.
        subject.undoDeleteNow(typeId)
        verify(recordTypeInteractor, never()).restore(any())
    }

    @Test
    fun `scheduleDelete followed by undoDeleteNow restores activity and running timer`(): Unit = runBlocking {
        val typeId = 7L
        val running = RunningRecord(
            id = typeId,
            timeStarted = 123456L,
            comment = "note",
            tags = listOf(RecordBase.Tag(tagId = 99L, numericValue = null)),
        )
        `when`(runningRecordInteractor.get(typeId)).thenReturn(running)

        subject.scheduleDelete(typeId)

        verify(recordTypeInteractor).archive(typeId)
        verify(removeRunningRecordMediator).remove(typeId)
        verify(externalViewsInteractor).onTypeArchive()

        subject.undoDeleteNow(typeId)

        verify(recordTypeInteractor).restore(typeId)
        verify(runningRecordInteractor).add(running)
        verify(externalViewsInteractor).onRunningRecordAdd(
            typeId = typeId,
            tagIds = listOf(99L),
            updateNotificationSwitch = true,
            lifecycleEvent = null,
        )
        verify(externalViewsInteractor).onRestoreFromArchive()

        // Subsequent dismiss after undo must not permanently delete.
        subject.commitDeleteNow(typeId)
        verify(removeRecordTypeMediator, never()).remove(any(), any())
    }

    @Test
    fun `commitDeleteNow skips permanent removal if activity was already restored manually`(): Unit = runBlocking {
        val typeId = 15L
        `when`(runningRecordInteractor.get(typeId)).thenReturn(null)
        `when`(recordTypeInteractor.get(typeId)).thenReturn(archivedType(typeId).copy(hidden = false))

        subject.scheduleDelete(typeId)
        subject.commitDeleteNow(typeId)

        verify(removeRecordTypeMediator, never()).remove(any(), any())
    }

    private fun archivedType(id: Long) = RecordType(
        id = id,
        name = "Test",
        icon = "",
        color = AppColor(colorId = 0, colorInt = ""),
        defaultDuration = 0L,
        note = "",
        hidden = true,
    )
}
