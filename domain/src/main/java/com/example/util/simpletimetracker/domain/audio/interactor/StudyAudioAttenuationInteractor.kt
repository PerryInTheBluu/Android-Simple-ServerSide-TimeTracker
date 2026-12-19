package com.example.util.simpletimetracker.domain.audio.interactor

import kotlinx.coroutines.flow.StateFlow

interface StudyAudioAttenuationInteractor {

    val isActive: StateFlow<Boolean>

    fun startMonitoring()

    suspend fun toggle(): ToggleResult

    suspend fun refresh()

    enum class ToggleResult {
        ENABLED,
        DISABLED,
        BLOCKED_NO_BLUETOOTH,
        UNSUPPORTED_ANDROID_VERSION,
    }
}
