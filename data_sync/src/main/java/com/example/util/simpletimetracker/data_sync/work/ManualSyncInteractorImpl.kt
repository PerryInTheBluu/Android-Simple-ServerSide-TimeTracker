package com.example.util.simpletimetracker.data_sync.work

import com.example.util.simpletimetracker.data_sync.engine.SyncEngine
import com.example.util.simpletimetracker.domain.notifications.interactor.ManualSyncInteractor
import javax.inject.Inject
import javax.inject.Singleton

@Singleton
class ManualSyncInteractorImpl @Inject constructor(
    private val syncEngine: SyncEngine,
) : ManualSyncInteractor {

    override suspend fun syncNow() {
        runCatching { syncEngine.syncNow() }
    }
}
