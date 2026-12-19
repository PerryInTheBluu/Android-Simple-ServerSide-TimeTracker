package com.example.util.simpletimetracker.data_sync.work

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import com.example.util.simpletimetracker.data_sync.api.SyncApi
import com.example.util.simpletimetracker.data_sync.keystore.SyncCredentialStore
import com.example.util.simpletimetracker.domain.notifications.interactor.RemoteRunningCheckInteractor
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import timber.log.Timber
import javax.inject.Inject
import javax.inject.Singleton

/**
 * Battery-friendly pre-check before firing an inactivity notification:
 * 1. Exits immediately if sync is not configured or the device has no active network.
 * 2. Performs a single tiny GET /api/timer/current call with a strict 3s timeout
 *    instead of running a full Room scan + push/pull inside the BroadcastReceiver.
 * 3. Only if a remote timer is actually running does it schedule a WorkManager sync
 *    to pull the running timer into the local database and suppress the reminder.
 */
@Singleton
class RemoteRunningCheckInteractorImpl @Inject constructor(
    @ApplicationContext private val context: Context,
    private val credentialStore: SyncCredentialStore,
    private val syncApi: SyncApi,
    private val syncScheduler: SyncScheduler,
) : RemoteRunningCheckInteractor {

    override suspend fun isRunningRemotely(): Boolean = withContext(Dispatchers.IO) {
        if (!credentialStore.isConfigured) return@withContext false
        if (!hasActiveNetwork()) return@withContext false

        val response = withTimeoutOrNull(CHECK_TIMEOUT_MS) {
            runCatching { syncApi.currentTimer() }
                .onFailure { Timber.d(it, "Remote running check failed; falling back to local state") }
                .getOrNull()
        } ?: return@withContext false

        if (response.running || response.has_active_fixed_entry) {
            Timber.i("Remote timer or fixed-duration entry active on server; suppressing inactivity reminder and triggering sync")
            syncScheduler.syncNow()
            return@withContext true
        }
        false
    }

    private fun hasActiveNetwork(): Boolean {
        val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
            ?: return false
        val network = cm.activeNetwork ?: return false
        val caps = cm.getNetworkCapabilities(network) ?: return false
        return caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
    }

    companion object {
        private const val CHECK_TIMEOUT_MS = 3_000L
    }
}
