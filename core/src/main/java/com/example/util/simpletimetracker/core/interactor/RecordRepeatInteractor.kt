package com.example.util.simpletimetracker.core.interactor

import com.example.util.simpletimetracker.core.R
import com.example.util.simpletimetracker.core.repo.ResourceRepo
import com.example.util.simpletimetracker.domain.prefs.interactor.PrefsInteractor
import com.example.util.simpletimetracker.domain.record.interactor.AddRunningRecordMediator
import com.example.util.simpletimetracker.domain.record.interactor.RemoveRunningRecordMediator
import com.example.util.simpletimetracker.domain.record.interactor.RecordInteractor
import com.example.util.simpletimetracker.domain.record.interactor.RunningRecordInteractor
import com.example.util.simpletimetracker.domain.record.model.Record
import com.example.util.simpletimetracker.domain.recordType.interactor.RecordTypeInteractor
import com.example.util.simpletimetracker.navigation.Router
import com.example.util.simpletimetracker.navigation.params.notification.SnackBarParams
import com.example.util.simpletimetracker.navigation.params.notification.ToastParams
import javax.inject.Inject

// Repeats previous record, if any.
class RecordRepeatInteractor @Inject constructor(
    private val recordInteractor: RecordInteractor,
    private val recordTypeInteractor: RecordTypeInteractor,
    private val runningRecordInteractor: RunningRecordInteractor,
    private val addRunningRecordMediator: AddRunningRecordMediator,
    private val removeRunningRecordMediator: RemoveRunningRecordMediator,
    private val prefsInteractor: PrefsInteractor,
    private val router: Router,
    private val resourceRepo: ResourceRepo,
) {

    /**
     * Repeat button behaviour: starts the most recent finished activity that
     * is not already running (walking back if the most recent finished record
     * matches the currently active activity).
     */
    suspend fun repeatButton(): ActionResult {
        return executeStopAndStartAction { messageResId ->
            SnackBarParams(
                message = resourceRepo.getString(messageResId),
                duration = SnackBarParams.Duration.Short,
            ).let(router::show)
        }
    }

    // Can be used when app is closed (ex. from widget or notification).
    suspend fun repeatButtonExternal(): ActionResult {
        return executeStopAndStartAction { messageResId ->
            ToastParams(
                message = resourceRepo.getString(messageResId),
            ).let(router::show)
        }
    }

    /**
     * Quick settings tile behaviour: uses the exact same rule — start the
     * most recent finished distinct activity and stop any running ones first.
     */
    suspend fun repeatForQuickTileExternal() {
        repeatButtonExternal()
    }

    suspend fun repeatWithoutMessage(): ActionResult {
        return executeStopAndStartAction(messageShower = {})
    }

    private suspend fun executeStopAndStartAction(
        messageShower: (messageResId: Int) -> Unit,
    ): ActionResult {
        val target = resolveRepeatTarget()
        if (target == null) {
            messageShower(R.string.running_records_repeat_no_prev_record)
            return ActionResult.NoPreviousFound
        }
        // Stop everything first, then start the target activity; the
        // target is resolved before stopping so the just stopped
        // records cannot shadow it.
        runningRecordInteractor.getAll().forEach {
            removeRunningRecordMediator.removeWithRecordAdd(it)
        }
        val includeComment = prefsInteractor.getShowCommentInput()
        addRunningRecordMediator.startTimer(
            typeId = target.typeId,
            tags = target.tags,
            comment = if (includeComment) target.comment else "",
        )
        messageShower(R.string.running_records_repeat_started)
        return ActionResult.Started
    }

    // Walk back past default-duration, archived, and currently running
    // activities so we start the latest distinct finished activity.
    private suspend fun resolveRepeatTarget(): Record? {
        val allTypes = recordTypeInteractor.getAll()
        val ignoredTypeIds = buildSet {
            allTypes
                .filter { it.defaultDuration != 0L || it.hidden }
                .forEach { add(it.id) }
            runningRecordInteractor.getAll()
                .forEach { add(it.id) }
        }
        return recordInteractor.getPrev(
            timeStarted = System.currentTimeMillis(),
            ignoreTypeIds = ignoredTypeIds.toList(),
        )
    }

    sealed interface ActionResult {
        object Started : ActionResult
        object NoPreviousFound : ActionResult
        object AlreadyTracking : ActionResult
    }
}