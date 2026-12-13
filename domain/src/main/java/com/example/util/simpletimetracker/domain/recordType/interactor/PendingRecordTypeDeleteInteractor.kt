package com.example.util.simpletimetracker.domain.recordType.interactor

import com.example.util.simpletimetracker.domain.notifications.interactor.LocalDataChangedBus
import com.example.util.simpletimetracker.domain.notifications.interactor.UpdateExternalViewsInteractor
import com.example.util.simpletimetracker.domain.record.interactor.RemoveRunningRecordMediator
import com.example.util.simpletimetracker.domain.record.interactor.RunningRecordInteractor
import com.example.util.simpletimetracker.domain.record.model.RecordBase
import com.example.util.simpletimetracker.domain.record.model.RunningRecord
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

/**
 * Coordinates deferred activity deletion so the user can undo the deletion
 * from the confirmation-free Undo snackbar after leaving the edit screen.
 */
@Singleton
class PendingRecordTypeDeleteInteractor @Inject constructor(
    private val recordTypeInteractor: RecordTypeInteractor,
    private val runningRecordInteractor: RunningRecordInteractor,
    private val removeRunningRecordMediator: RemoveRunningRecordMediator,
    private val removeRecordTypeMediator: RemoveRecordTypeMediator,
    private val externalViewsInteractor: UpdateExternalViewsInteractor,
) {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val pending = ConcurrentHashMap<Long, PendingDelete>()

    suspend fun scheduleDelete(typeId: Long) {
        val runningRecord = runningRecordInteractor.get(typeId)
        pending[typeId] = PendingDelete(runningRecord = runningRecord)
        recordTypeInteractor.archive(typeId)
        if (runningRecord != null) {
            removeRunningRecordMediator.remove(typeId)
        }
        externalViewsInteractor.onTypeArchive()
    }

    fun undoDelete(typeId: Long) {
        scope.launch { undoDeleteNow(typeId) }
    }

    fun commitDelete(typeId: Long) {
        scope.launch { commitDeleteNow(typeId) }
    }

    internal suspend fun undoDeleteNow(typeId: Long) {
        val entry = pending.remove(typeId) ?: return
        if (!entry.resolved.compareAndSet(false, true)) return

        recordTypeInteractor.restore(typeId)
        entry.runningRecord?.let { running ->
            runningRecordInteractor.add(running)
            externalViewsInteractor.onRunningRecordAdd(
                typeId = typeId,
                tagIds = running.tags.map(RecordBase.Tag::tagId),
                updateNotificationSwitch = true,
                lifecycleEvent = null,
            )
        }
        externalViewsInteractor.onRestoreFromArchive()
        LocalDataChangedBus.publish()
    }

    internal suspend fun commitDeleteNow(typeId: Long) {
        val entry = pending.remove(typeId) ?: return
        if (!entry.resolved.compareAndSet(false, true)) return

        // Guard against manual restore from Archive while the snackbar was visible.
        if (recordTypeInteractor.get(typeId)?.hidden != true) return

        removeRunningRecordMediator.remove(typeId)
        removeRecordTypeMediator.remove(typeId, fromArchive = false)
    }

    private data class PendingDelete(
        val runningRecord: RunningRecord?,
        val resolved: AtomicBoolean = AtomicBoolean(false),
    )
}
