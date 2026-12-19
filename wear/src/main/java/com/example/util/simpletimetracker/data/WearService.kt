/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */
package com.example.util.simpletimetracker.data

import com.google.android.gms.tasks.Task
import com.google.android.gms.tasks.TaskCompletionSource
import com.google.android.gms.wearable.WearableListenerService
import dagger.hilt.android.AndroidEntryPoint
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import javax.inject.Inject

/**
 * Landing point for messages coming to Wear from Mobile.
 *
 * Implemented as a Service so that it can receive messages even when the Wear app is stopped or
 * in the background.
 */
@AndroidEntryPoint
class WearService : WearableListenerService() {

    @Inject
    lateinit var wearMessenger: WearMessenger

    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    override fun onRequest(
        nodeId: String,
        path: String,
        request: ByteArray,
    ): Task<ByteArray>? {
        // Answer asynchronously so the binder thread is not blocked.
        val taskSource = TaskCompletionSource<ByteArray>()
        serviceScope.launch {
            try {
                val result = wearMessenger.onRequest(path)
                taskSource.trySetResult(result)
            } catch (e: Exception) {
                taskSource.trySetException(e)
            }
        }
        return taskSource.task
    }

    override fun onDestroy() {
        serviceScope.cancel()
        super.onDestroy()
    }
}
