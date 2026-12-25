package com.example.util.simpletimetracker.alarm

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.media.RingtoneManager
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import androidx.core.app.NotificationCompat

class ServerAlarmReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != ServerAlarmScheduler.ACTION_FIRE_ALARM) return

        val alarmId = intent.getStringExtra(ServerAlarmScheduler.EXTRA_ALARM_ID).orEmpty()
        val label = intent.getStringExtra(ServerAlarmScheduler.EXTRA_LABEL).orEmpty()
        val kindName = intent.getStringExtra(ServerAlarmScheduler.EXTRA_KIND).orEmpty()
        val kind = runCatching { AlarmKind.valueOf(kindName) }.getOrDefault(AlarmKind.ALARM)
        val bibMode = intent.getBooleanExtra(ServerAlarmScheduler.EXTRA_BIB_MODE, true)
        val firedAtMs = intent.getLongExtra(ServerAlarmScheduler.EXTRA_FIRED_AT_MS, System.currentTimeMillis())

        val withinRingWindow = AlarmSoundPolicy.isWithinRingWindow(
            firedAtMs = firedAtMs,
            nowMs = System.currentTimeMillis(),
        )
        val btConnected = isBluetoothAudioConnected(context)
        val playSound = withinRingWindow && AlarmSoundPolicy.shouldPlaySound(
            bibMode = bibMode,
            bluetoothAudioConnected = btConnected,
        )
        val stream = AlarmSoundPolicy.streamForKind(kind)

        showNotification(
            context = context,
            alarmId = alarmId,
            kind = kind,
            label = label.ifBlank { if (kind == AlarmKind.ALARM) "Wecker" else "Pomodoro" },
            stream = stream,
            playSound = playSound,
            shouldVibrate = withinRingWindow,
        )
        if (withinRingWindow) {
            triggerVibration(context)
        }
    }

    private fun isBluetoothAudioConnected(context: Context): Boolean {
        val audioManager = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return false
        val devices = audioManager.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
        return devices.any { device ->
            when (device.type) {
                AudioDeviceInfo.TYPE_BLUETOOTH_A2DP,
                AudioDeviceInfo.TYPE_BLUETOOTH_SCO,
                AudioDeviceInfo.TYPE_BLE_HEADSET,
                AudioDeviceInfo.TYPE_BLE_SPEAKER,
                -> true
                else -> false
            }
        }
    }

    private fun showNotification(
        context: Context,
        alarmId: String,
        kind: AlarmKind,
        label: String,
        stream: String,
        playSound: Boolean,
        shouldVibrate: Boolean,
    ) {
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        val channelId = if (stream == AlarmSoundPolicy.STREAM_ALARM) {
            if (playSound) CHANNEL_ALARM_SOUND else CHANNEL_ALARM_SILENT
        } else {
            if (playSound) CHANNEL_POMODORO_SOUND else CHANNEL_POMODORO_SILENT
        }
        ensureChannel(nm, channelId, kind, stream, playSound, shouldVibrate)

        val builder = NotificationCompat.Builder(context, channelId)
            .setSmallIcon(android.R.drawable.ic_lock_idle_alarm)
            .setContentTitle(if (kind == AlarmKind.ALARM) "Wecker" else "Pomodoro")
            .setContentText(label)
            .setPriority(
                if (kind == AlarmKind.ALARM) {
                    NotificationCompat.PRIORITY_HIGH
                } else {
                    NotificationCompat.PRIORITY_DEFAULT
                },
            )
            .setCategory(
                if (kind == AlarmKind.ALARM) {
                    NotificationCompat.CATEGORY_ALARM
                } else {
                    NotificationCompat.CATEGORY_REMINDER
                },
            )
            .setAutoCancel(true)
            .setOngoing(kind == AlarmKind.ALARM)

        if (!playSound) {
            builder.setSilent(true)
        }
        nm.notify(alarmId.ifBlank { kind.name }.hashCode(), builder.build())
    }

    private fun ensureChannel(
        nm: NotificationManager,
        channelId: String,
        kind: AlarmKind,
        stream: String,
        playSound: Boolean,
        shouldVibrate: Boolean,
    ) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        if (nm.getNotificationChannel(channelId) != null) return

        val importance = if (kind == AlarmKind.ALARM) {
            NotificationManager.IMPORTANCE_HIGH
        } else {
            NotificationManager.IMPORTANCE_DEFAULT
        }
        val name = if (kind == AlarmKind.ALARM) "TimeTracker Wecker" else "TimeTracker Pomodoro"
        val channel = NotificationChannel(channelId, name, importance).apply {
            enableVibration(shouldVibrate)
            if (playSound) {
                val uri = if (stream == AlarmSoundPolicy.STREAM_ALARM) {
                    RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)
                } else {
                    RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
                }
                val usage = if (stream == AlarmSoundPolicy.STREAM_ALARM) {
                    AudioAttributes.USAGE_ALARM
                } else {
                    AudioAttributes.USAGE_NOTIFICATION
                }
                setSound(
                    uri,
                    AudioAttributes.Builder()
                        .setUsage(usage)
                        .build(),
                )
            } else {
                setSound(null, null)
            }
        }
        nm.createNotificationChannel(channel)
    }

    private fun triggerVibration(context: Context) {
        @Suppress("DEPRECATION")
        val vibrator = context.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator ?: return
        if (!vibrator.hasVibrator()) return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            vibrator.vibrate(VibrationEffect.createOneShot(400L, VibrationEffect.DEFAULT_AMPLITUDE))
        } else {
            @Suppress("DEPRECATION")
            vibrator.vibrate(400L)
        }
    }

    companion object {
        private const val CHANNEL_ALARM_SOUND = "stt_server_alarm_sound"
        private const val CHANNEL_ALARM_SILENT = "stt_server_alarm_silent"
        private const val CHANNEL_POMODORO_SOUND = "stt_server_pomodoro_sound"
        private const val CHANNEL_POMODORO_SILENT = "stt_server_pomodoro_silent"
    }
}
