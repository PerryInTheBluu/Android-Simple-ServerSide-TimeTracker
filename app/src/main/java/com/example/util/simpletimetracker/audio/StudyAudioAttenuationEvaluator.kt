package com.example.util.simpletimetracker.audio

import kotlin.math.abs

/**
 * Pure decision & fade-ramp math helper for manual audio attenuation in the Uni tab.
 */
object StudyAudioAttenuationEvaluator {

    const val DEFAULT_GAIN_DB = -20
    const val DEFAULT_FADE_DURATION_SEC = 3
    const val FADE_STEP_MS = 50L

    val GAIN_DB_OPTIONS = listOf(-5, -10, -15, -20, -25, -30)
    val FADE_DURATION_OPTIONS_SEC = listOf(0, 1, 2, 3, 5, 10)

    // Android AudioDeviceInfo integer constants kept as literals so this helper
    // stays pure-JVM unit-testable regardless of compile/min SDK guards.
    private const val TYPE_BLUETOOTH_SCO = 7
    private const val TYPE_BLUETOOTH_A2DP = 8
    private const val TYPE_HEARING_AID = 23
    private const val TYPE_BLE_HEADSET = 26
    private const val TYPE_BLE_SPEAKER = 27
    private const val TYPE_BLE_BROADCAST = 30

    private val BLUETOOTH_AUDIO_OUTPUT_TYPES = setOf(
        TYPE_BLUETOOTH_SCO,
        TYPE_BLUETOOTH_A2DP,
        TYPE_HEARING_AID,
        TYPE_BLE_HEADSET,
        TYPE_BLE_SPEAKER,
        TYPE_BLE_BROADCAST,
    )

    fun clampGainDb(gainDb: Int): Int = gainDb.coerceIn(-30, -1)

    fun clampFadeDurationSec(seconds: Int): Int = seconds.coerceIn(0, 15)

    fun canActivate(
        featureEnabled: Boolean,
        bluetoothOnly: Boolean,
        isBluetoothAudioConnected: Boolean,
    ): Boolean {
        if (!featureEnabled) return false
        return !bluetoothOnly || isBluetoothAudioConnected
    }

    fun interpolateGainDb(
        startDb: Float,
        endDb: Float,
        fraction: Float,
    ): Float {
        val t = fraction.coerceIn(0f, 1f)
        return startDb + (endDb - startDb) * t
    }

    fun computeFadeDurationMs(
        startDb: Float,
        endDb: Float,
        maxReferenceDb: Float,
        configuredDurationMs: Long,
    ): Long {
        if (configuredDurationMs <= 0L) return 0L
        val delta = abs(endDb - startDb)
        if (delta < 0.01f) return 0L
        val reference = abs(maxReferenceDb).coerceAtLeast(1f)
        val ratio = (delta / reference).coerceIn(0.05f, 1f)
        return (configuredDurationMs * ratio).toLong()
    }

    fun isBluetoothAudioDeviceType(deviceType: Int): Boolean {
        return deviceType in BLUETOOTH_AUDIO_OUTPUT_TYPES
    }
}
