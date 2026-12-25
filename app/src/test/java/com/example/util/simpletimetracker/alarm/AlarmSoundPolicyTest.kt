package com.example.util.simpletimetracker.alarm

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AlarmSoundPolicyTest {

    @Test
    fun `bib mode allows sound only with bluetooth audio`() {
        assertFalse(AlarmSoundPolicy.shouldPlaySound(bibMode = true, bluetoothAudioConnected = false))
        assertTrue(AlarmSoundPolicy.shouldPlaySound(bibMode = true, bluetoothAudioConnected = true))
    }

    @Test
    fun `non bib mode always allows sound`() {
        assertTrue(AlarmSoundPolicy.shouldPlaySound(bibMode = false, bluetoothAudioConnected = false))
        assertTrue(AlarmSoundPolicy.shouldPlaySound(bibMode = false, bluetoothAudioConnected = true))
    }

    @Test
    fun `ring window stops after 15 minutes`() {
        val firedAt = 1_000_000L
        assertTrue(AlarmSoundPolicy.isWithinRingWindow(firedAt, firedAt + 14 * 60 * 1000L))
        assertFalse(AlarmSoundPolicy.isWithinRingWindow(firedAt, firedAt + 15 * 60 * 1000L))
        assertFalse(AlarmSoundPolicy.isWithinRingWindow(firedAt, firedAt + 20 * 60 * 1000L))
    }

    @Test
    fun `stream mapping matches alarm vs pomodoro`() {
        assertEquals(AlarmSoundPolicy.STREAM_ALARM, AlarmSoundPolicy.streamForKind(AlarmKind.ALARM))
        assertEquals(AlarmSoundPolicy.STREAM_NOTIFICATION, AlarmSoundPolicy.streamForKind(AlarmKind.POMODORO))
    }
}
