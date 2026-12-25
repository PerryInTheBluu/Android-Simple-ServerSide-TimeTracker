package com.example.util.simpletimetracker.alarm

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build

/**
 * Lightweight Doze-safe one-shot alarm scheduler using AlarmManager.
 * Avoids keeping a permanent WebSocket connection open on Android.
 */
object ServerAlarmScheduler {

    const val ACTION_FIRE_ALARM = "com.example.util.simpletimetracker.action.FIRE_SERVER_ALARM"
    const val EXTRA_ALARM_ID = "extra_alarm_id"
    const val EXTRA_LABEL = "extra_label"
    const val EXTRA_KIND = "extra_kind"
    const val EXTRA_BIB_MODE = "extra_bib_mode"
    const val EXTRA_FIRED_AT_MS = "extra_fired_at_ms"

    fun schedule(
        context: Context,
        alarmId: String,
        triggerAtMs: Long,
        label: String,
        kind: AlarmKind,
        bibMode: Boolean = true,
    ) {
        val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
        val pendingIntent = buildPendingIntent(
            context = context,
            alarmId = alarmId,
            label = label,
            kind = kind,
            bibMode = bibMode,
            firedAtMs = triggerAtMs,
        )
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !alarmManager.canScheduleExactAlarms()) {
            alarmManager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMs, pendingIntent)
        } else {
            try {
                alarmManager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMs, pendingIntent)
            } catch (_: SecurityException) {
                alarmManager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMs, pendingIntent)
            }
        }
    }

    fun cancel(
        context: Context,
        alarmId: String,
    ) {
        val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
        val intent = Intent(context, ServerAlarmReceiver::class.java).apply {
            action = ACTION_FIRE_ALARM
        }
        val pendingIntent = PendingIntent.getBroadcast(
            context,
            alarmId.hashCode(),
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        alarmManager.cancel(pendingIntent)
    }

    private fun buildPendingIntent(
        context: Context,
        alarmId: String,
        label: String,
        kind: AlarmKind,
        bibMode: Boolean,
        firedAtMs: Long,
    ): PendingIntent {
        val intent = Intent(context, ServerAlarmReceiver::class.java).apply {
            action = ACTION_FIRE_ALARM
            putExtra(EXTRA_ALARM_ID, alarmId)
            putExtra(EXTRA_LABEL, label)
            putExtra(EXTRA_KIND, kind.name)
            putExtra(EXTRA_BIB_MODE, bibMode)
            putExtra(EXTRA_FIRED_AT_MS, firedAtMs)
        }
        return PendingIntent.getBroadcast(
            context,
            alarmId.hashCode(),
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }
}
