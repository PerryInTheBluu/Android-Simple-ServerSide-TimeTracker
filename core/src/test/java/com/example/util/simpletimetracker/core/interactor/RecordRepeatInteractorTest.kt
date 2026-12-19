package com.example.util.simpletimetracker.core.interactor

import com.example.util.simpletimetracker.core.R
import com.example.util.simpletimetracker.core.repo.ResourceRepo
import com.example.util.simpletimetracker.domain.color.model.AppColor
import com.example.util.simpletimetracker.domain.prefs.interactor.PrefsInteractor
import com.example.util.simpletimetracker.domain.record.interactor.AddRunningRecordMediator
import com.example.util.simpletimetracker.domain.record.interactor.RecordInteractor
import com.example.util.simpletimetracker.domain.record.interactor.RemoveRunningRecordMediator
import com.example.util.simpletimetracker.domain.record.interactor.RunningRecordInteractor
import com.example.util.simpletimetracker.domain.record.model.Record
import com.example.util.simpletimetracker.domain.record.model.RecordBase
import com.example.util.simpletimetracker.domain.record.model.RunningRecord
import com.example.util.simpletimetracker.domain.recordType.interactor.RecordTypeInteractor
import com.example.util.simpletimetracker.domain.recordType.model.RecordType
import com.example.util.simpletimetracker.navigation.Router
import com.example.util.simpletimetracker.navigation.params.notification.SnackBarParams
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Test
import org.mockito.ArgumentMatchers.anyList
import org.mockito.ArgumentMatchers.anyLong
import org.mockito.Mockito.inOrder
import org.mockito.Mockito.mock
import org.mockito.Mockito.verify
import org.mockito.Mockito.`when`

class RecordRepeatInteractorTest {

    @Test
    fun `idle starts latest finished record with tags and preserves comment when enabled`() = runBlocking {
        val deps = createDeps(showCommentInput = true)
        `when`(deps.recordTypeInteractor.getAll()).thenReturn(listOf(type(1), type(2)))
        `when`(deps.runningRecordInteractor.getAll()).thenReturn(emptyList())
        val expected = record(
            id = 10,
            typeId = 2,
            timeStarted = 1000,
            timeEnded = 2000,
            comment = "note",
            tags = listOf(RecordBase.Tag(tagId = 99, numericValue = null)),
        )
        `when`(deps.recordInteractor.getPrev(anyLong(), anyList())).thenAnswer { invocation ->
            val ignored = invocation.getArgument<List<Long>>(1)
            assertEquals(emptyList<Long>(), ignored)
            expected
        }

        val result = deps.subject.repeatButton()

        assertEquals(RecordRepeatInteractor.ActionResult.Started, result)
        verify(deps.addRunningRecordMediator).startTimer(
            typeId = 2,
            tags = expected.tags,
            comment = "note",
        )
        verify(deps.router).show(
            SnackBarParams(
                message = "started",
                duration = SnackBarParams.Duration.Short,
            ),
        )
    }

    @Test
    fun `running A skips A and starts latest distinct finished activity C`() = runBlocking {
        val deps = createDeps()
        val runningA = RunningRecord(id = 1, timeStarted = 5000, comment = "", tags = emptyList())
        val olderC = record(id = 11, typeId = 3, timeStarted = 1000, timeEnded = 2000)

        `when`(deps.recordTypeInteractor.getAll()).thenReturn(listOf(type(1), type(2), type(3)))
        `when`(deps.runningRecordInteractor.getAll()).thenReturn(listOf(runningA))
        `when`(deps.recordInteractor.getPrev(anyLong(), anyList())).thenAnswer { invocation ->
            val ignored = invocation.getArgument<List<Long>>(1)
            assertEquals(setOf(1L), ignored.toSet())
            olderC
        }

        val result = deps.subject.repeatButton()

        assertEquals(RecordRepeatInteractor.ActionResult.Started, result)
        val ordered = inOrder(deps.removeRunningRecordMediator, deps.addRunningRecordMediator)
        ordered.verify(deps.removeRunningRecordMediator).removeWithRecordAdd(runningA)
        ordered.verify(deps.addRunningRecordMediator).startTimer(
            typeId = 3,
            tags = emptyList(),
            comment = "",
        )
    }

    @Test
    fun `excludes hidden archived and default duration activities`() = runBlocking {
        val deps = createDeps()
        val runningA = RunningRecord(id = 1, timeStarted = 5000, comment = "", tags = emptyList())
        `when`(deps.recordTypeInteractor.getAll()).thenReturn(
            listOf(
                type(id = 1),
                type(id = 2, defaultDuration = 600),
                type(id = 3, hidden = true),
                type(id = 4),
            ),
        )
        `when`(deps.runningRecordInteractor.getAll()).thenReturn(listOf(runningA))
        `when`(deps.recordInteractor.getPrev(anyLong(), anyList())).thenAnswer { invocation ->
            val ignored = invocation.getArgument<List<Long>>(1).toSet()
            assertEquals(setOf(1L, 2L, 3L), ignored)
            null
        }

        val result = deps.subject.repeatButton()

        assertEquals(RecordRepeatInteractor.ActionResult.NoPreviousFound, result)
        verify(deps.router).show(
            SnackBarParams(
                message = "none",
                duration = SnackBarParams.Duration.Short,
            ),
        )
    }

    @Test
    fun `suppresses copied comment when showCommentInput is disabled`() = runBlocking {
        val deps = createDeps(showCommentInput = false)
        `when`(deps.recordTypeInteractor.getAll()).thenReturn(listOf(type(1), type(2)))
        `when`(deps.runningRecordInteractor.getAll()).thenReturn(emptyList())
        val expected = record(
            id = 12,
            typeId = 2,
            timeStarted = 1000,
            timeEnded = 2000,
            comment = "secret note",
        )
        `when`(deps.recordInteractor.getPrev(anyLong(), anyList())).thenReturn(expected)

        val result = deps.subject.repeatButton()

        assertEquals(RecordRepeatInteractor.ActionResult.Started, result)
        verify(deps.addRunningRecordMediator).startTimer(
            typeId = 2,
            tags = emptyList(),
            comment = "",
        )
    }

    private fun createDeps(showCommentInput: Boolean = false): TestDeps {
        val recordInteractor = mock(RecordInteractor::class.java)
        val recordTypeInteractor = mock(RecordTypeInteractor::class.java)
        val runningRecordInteractor = mock(RunningRecordInteractor::class.java)
        val addRunningRecordMediator = mock(AddRunningRecordMediator::class.java)
        val removeRunningRecordMediator = mock(RemoveRunningRecordMediator::class.java)
        val prefsInteractor = mock(PrefsInteractor::class.java)
        val router = mock(Router::class.java)
        val resourceRepo = mock(ResourceRepo::class.java)
        runBlocking { `when`(prefsInteractor.getShowCommentInput()).thenReturn(showCommentInput) }
        `when`(resourceRepo.getString(R.string.running_records_repeat_started)).thenReturn("started")
        `when`(resourceRepo.getString(R.string.running_records_repeat_no_prev_record)).thenReturn("none")

        val subject = RecordRepeatInteractor(
            recordInteractor = recordInteractor,
            recordTypeInteractor = recordTypeInteractor,
            runningRecordInteractor = runningRecordInteractor,
            addRunningRecordMediator = addRunningRecordMediator,
            removeRunningRecordMediator = removeRunningRecordMediator,
            prefsInteractor = prefsInteractor,
            router = router,
            resourceRepo = resourceRepo,
        )
        return TestDeps(
            subject = subject,
            recordInteractor = recordInteractor,
            recordTypeInteractor = recordTypeInteractor,
            runningRecordInteractor = runningRecordInteractor,
            addRunningRecordMediator = addRunningRecordMediator,
            removeRunningRecordMediator = removeRunningRecordMediator,
            router = router,
        )
    }

    private fun type(
        id: Long,
        defaultDuration: Long = 0L,
        hidden: Boolean = false,
    ): RecordType = RecordType(
        id = id,
        name = "Type $id",
        icon = "",
        color = AppColor(colorId = 0, colorInt = ""),
        defaultDuration = defaultDuration,
        note = "",
        hidden = hidden,
    )

    private fun record(
        id: Long,
        typeId: Long,
        timeStarted: Long,
        timeEnded: Long,
        comment: String = "",
        tags: List<RecordBase.Tag> = emptyList(),
    ): Record = Record(
        id = id,
        typeId = typeId,
        timeStarted = timeStarted,
        timeEnded = timeEnded,
        comment = comment,
        tags = tags,
    )

    private data class TestDeps(
        val subject: RecordRepeatInteractor,
        val recordInteractor: RecordInteractor,
        val recordTypeInteractor: RecordTypeInteractor,
        val runningRecordInteractor: RunningRecordInteractor,
        val addRunningRecordMediator: AddRunningRecordMediator,
        val removeRunningRecordMediator: RemoveRunningRecordMediator,
        val router: Router,
    )
}
