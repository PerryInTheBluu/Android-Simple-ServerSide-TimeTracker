package com.example.util.simpletimetracker.data_sync.work

import android.content.Context
import androidx.hilt.work.HiltWorker
import androidx.work.CoroutineWorker
import androidx.work.WorkerParameters
import com.example.util.simpletimetracker.data_sync.engine.SyncEngine
import com.example.util.simpletimetracker.domain.timetable.interactor.CalendarSubscriptionSyncInteractor
import dagger.assisted.Assisted
import dagger.assisted.AssistedInject
import kotlinx.coroutines.CancellationException

/**
 * Periodic background sync. Runs even when the app is closed, but never
 * blocks the running timer because all work happens off the UI thread
 * against the local database.
 */
@HiltWorker
class SyncWorker @AssistedInject constructor(
    @Assisted appContext: Context,
    @Assisted workerParams: WorkerParameters,
    private val syncEngine: SyncEngine,
    private val calendarSubscriptionSyncInteractor: CalendarSubscriptionSyncInteractor,
) : CoroutineWorker(appContext, workerParams) {

    override suspend fun doWork(): Result {
        return try {
            syncEngine.syncNow()
            runCatching {
                calendarSubscriptionSyncInteractor.syncAll()
            }
            Result.success()
        } catch (e: CancellationException) {
            // Worker was cancelled (app closed, constraints changed) – do not
            // retry, just propagate so WorkManager handles it correctly.
            throw e
        } catch (e: Exception) {
            if (runAttemptCount < MAX_RETRIES) Result.retry() else Result.failure()
        }
    }

    companion object {
        private const val MAX_RETRIES = 3
        const val PERIODIC_INTERVAL_HOURS = 1L
    }
}
