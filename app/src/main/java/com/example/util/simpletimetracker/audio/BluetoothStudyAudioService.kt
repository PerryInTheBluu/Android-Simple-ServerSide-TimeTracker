package com.example.util.simpletimetracker.audio

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import com.example.util.simpletimetracker.feature_notification.R as notificationR
import com.example.util.simpletimetracker.resources.R as resourcesR
import com.example.util.simpletimetracker.ui.MainActivity
import kotlin.math.abs

/**
 * Lightweight foreground service keeping global audio attenuation
 * alive while the user is in background or with screen off.
 */
class BluetoothStudyAudioService : Service() {

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        ensureNotificationChannel()

        val gainDb = intent?.getIntExtra(
            EXTRA_GAIN_DB,
            StudyAudioAttenuationEvaluator.DEFAULT_GAIN_DB,
        ) ?: StudyAudioAttenuationEvaluator.DEFAULT_GAIN_DB

        val launchIntent = Intent(this, MainActivity::class.java).apply {
            addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        }
        val pendingIntent = PendingIntent.getActivity(
            this,
            0,
            launchIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        val notification = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(notificationR.drawable.ic_notification)
            .setContentTitle(getString(resourcesR.string.study_audio_attenuation_notification_title, gainDb))
            .setContentText(getString(resourcesR.string.study_audio_attenuation_notification_text, abs(gainDb)))
            .setContentIntent(pendingIntent)
            .setOngoing(true)
            .setSilent(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .build()

        val serviceType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
        } else {
            0
        }
        ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, serviceType)
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        super.onDestroy()
    }

    private fun ensureNotificationChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val manager = getSystemService(NotificationManager::class.java) ?: return
        if (manager.getNotificationChannel(CHANNEL_ID) != null) return

        val channel = NotificationChannel(
            CHANNEL_ID,
            getString(resourcesR.string.study_audio_attenuation_channel_name),
            NotificationManager.IMPORTANCE_LOW,
        ).apply {
            setSound(null, null)
            enableVibration(false)
            setShowBadge(false)
        }
        manager.createNotificationChannel(channel)
    }

    companion object {
        const val EXTRA_GAIN_DB = "extra_gain_db"
        private const val CHANNEL_ID = "study_audio_attenuation"
        private const val NOTIFICATION_ID = 94821
    }
}
