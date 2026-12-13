package com.example.util.simpletimetracker.audio

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class StudyAudioAttenuationEvaluatorTest {

    @Test
    fun `canActivate respects feature toggle and bluetooth-only guard`() {
        assertTrue(
            StudyAudioAttenuationEvaluator.canActivate(
                featureEnabled = true,
                bluetoothOnly = true,
                isBluetoothAudioConnected = true,
            ),
        )
        assertFalse(
            StudyAudioAttenuationEvaluator.canActivate(
                featureEnabled = true,
                bluetoothOnly = true,
                isBluetoothAudioConnected = false,
            ),
        )
        assertTrue(
            StudyAudioAttenuationEvaluator.canActivate(
                featureEnabled = true,
                bluetoothOnly = false,
                isBluetoothAudioConnected = false,
            ),
        )
        assertFalse(
            StudyAudioAttenuationEvaluator.canActivate(
                featureEnabled = false,
                bluetoothOnly = false,
                isBluetoothAudioConnected = true,
            ),
        )
    }

    @Test
    fun `clamps gain dB and fade duration safely`() {
        assertEquals(-30, StudyAudioAttenuationEvaluator.clampGainDb(-60))
        assertEquals(-1, StudyAudioAttenuationEvaluator.clampGainDb(5))
        assertEquals(-20, StudyAudioAttenuationEvaluator.clampGainDb(-20))

        assertEquals(0, StudyAudioAttenuationEvaluator.clampFadeDurationSec(-2))
        assertEquals(15, StudyAudioAttenuationEvaluator.clampFadeDurationSec(40))
        assertEquals(3, StudyAudioAttenuationEvaluator.clampFadeDurationSec(3))
    }

    @Test
    fun `interpolates gain dB linearly with clamped progress`() {
        assertEquals(0f, StudyAudioAttenuationEvaluator.interpolateGainDb(0f, -20f, -0.5f), 0.001f)
        assertEquals(-10f, StudyAudioAttenuationEvaluator.interpolateGainDb(0f, -20f, 0.5f), 0.001f)
        assertEquals(-20f, StudyAudioAttenuationEvaluator.interpolateGainDb(0f, -20f, 1.5f), 0.001f)
        assertEquals(-5f, StudyAudioAttenuationEvaluator.interpolateGainDb(-20f, 0f, 0.75f), 0.001f)
    }

    @Test
    fun `computes proportional fade duration for full 3s fade, mid-fade reversal, and 0s instant fade`() {
        assertEquals(
            3000L,
            StudyAudioAttenuationEvaluator.computeFadeDurationMs(
                startDb = 0f,
                endDb = -20f,
                maxReferenceDb = -20f,
                configuredDurationMs = 3000L,
            ),
        )
        assertEquals(
            1500L,
            StudyAudioAttenuationEvaluator.computeFadeDurationMs(
                startDb = -10f,
                endDb = 0f,
                maxReferenceDb = -20f,
                configuredDurationMs = 3000L,
            ),
        )
        assertEquals(
            0L,
            StudyAudioAttenuationEvaluator.computeFadeDurationMs(
                startDb = 0f,
                endDb = -20f,
                maxReferenceDb = -20f,
                configuredDurationMs = 0L,
            ),
        )
        assertEquals(
            0L,
            StudyAudioAttenuationEvaluator.computeFadeDurationMs(
                startDb = -20f,
                endDb = -20f,
                maxReferenceDb = -20f,
                configuredDurationMs = 3000L,
            ),
        )
    }

    @Test
    fun `identifies Bluetooth audio output device types accurately`() {
        // Bluetooth A2DP (8), SCO (7), Hearing Aid (23), BLE Headset (26), BLE Speaker (27), BLE Broadcast (30)
        listOf(7, 8, 23, 26, 27, 30).forEach { type ->
            assertTrue(StudyAudioAttenuationEvaluator.isBluetoothAudioDeviceType(type))
        }
        // Built-in speaker (2), wired headset (3), wired headphones (4), USB headset (22)
        listOf(2, 3, 4, 22).forEach { type ->
            assertFalse(StudyAudioAttenuationEvaluator.isBluetoothAudioDeviceType(type))
        }
    }
}
