package com.example.util.simpletimetracker.alarm

enum class AlarmKind {
    ALARM,
    POMODORO,
}

object AlarmSoundPolicy {

    const val DEFAULT_MAX_RING_MS: Long = 15 * 60 * 1000L
    const val STREAM_ALARM: String = "alarm"
    const val STREAM_NOTIFICATION: String = "notification"

    /**
     * In library mode (bibMode), sound is allowed only when Bluetooth audio is connected.
     * Otherwise visual notifications and vibration remain active without loudspeaker output.
     */
    fun shouldPlaySound(
        bibMode: Boolean,
        bluetoothAudioConnected: Boolean,
    ): Boolean {
        return !bibMode || bluetoothAudioConnected
    }

    /**
     * Enforces the 15-minute ring/vibration cutoff while leaving the visual banner visible.
     */
    fun isWithinRingWindow(
        firedAtMs: Long,
        nowMs: Long,
        maxRingMs: Long = DEFAULT_MAX_RING_MS,
    ): Boolean {
        if (nowMs < firedAtMs) return true
        return (nowMs - firedAtMs) < maxRingMs
    }

    /**
     * Alarms use the alarm stream (ignores silent mode outside bibMode);
     * Pomodoro phase transitions use the notification stream.
     */
    fun streamForKind(kind: AlarmKind): String {
        return when (kind) {
            AlarmKind.ALARM -> STREAM_ALARM
            AlarmKind.POMODORO -> STREAM_NOTIFICATION
        }
    }
}
