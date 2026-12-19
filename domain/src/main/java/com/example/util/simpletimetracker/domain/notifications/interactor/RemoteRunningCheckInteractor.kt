package com.example.util.simpletimetracker.domain.notifications.interactor

interface RemoteRunningCheckInteractor {

    /**
     * Checks with minimal battery impact whether a timer is already running
     * on the sync server (for example started on PC or web dashboard).
     *
     * Returns true when a remote timer is active (and triggers a background
     * sync to pull it), or false when no remote timer is running, sync is not
     * configured, the device is offline, or the short timeout expires.
     */
    suspend fun isRunningRemotely(): Boolean
}
