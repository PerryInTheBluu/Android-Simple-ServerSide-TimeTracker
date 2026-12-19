package com.example.util.simpletimetracker.feature_widget.clock

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.Context
import android.content.Intent
import android.os.SystemClock
import android.view.View
import android.widget.RemoteViews
import com.example.util.simpletimetracker.core.extension.allowDiskRead
import com.example.util.simpletimetracker.core.utils.PendingIntents
import com.example.util.simpletimetracker.domain.record.interactor.RunningRecordInteractor
import com.example.util.simpletimetracker.feature_widget.R
import dagger.hilt.android.AndroidEntryPoint
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.launch
import javax.inject.Inject

@AndroidEntryPoint
class WidgetClockProvider : AppWidgetProvider() {

    @Inject
    lateinit var runningRecordInteractor: RunningRecordInteractor

    override fun onUpdate(
        context: Context?,
        appWidgetManager: AppWidgetManager?,
        appWidgetIds: IntArray?,
    ) {
        appWidgetIds?.forEach { widgetId ->
            updateAppWidget(context, appWidgetManager, widgetId)
        }
    }

    private fun updateAppWidget(
        context: Context?,
        appWidgetManager: AppWidgetManager?,
        appWidgetId: Int,
    ) {
        if (context == null || appWidgetManager == null) return

        allowDiskRead { MainScope() }.launch {
            val running = runningRecordInteractor.getAll().firstOrNull()
            val views = RemoteViews(context.packageName, R.layout.widget_clock_layout)

            if (running != null) {
                val base = SystemClock.elapsedRealtime() - (System.currentTimeMillis() - running.timeStarted)
                views.setChronometer(R.id.clockTimer, base, null, true)
                views.setViewVisibility(R.id.clockTimer, View.VISIBLE)
            } else {
                views.setChronometer(R.id.clockTimer, SystemClock.elapsedRealtime(), null, false)
                views.setViewVisibility(R.id.clockTimer, View.VISIBLE)
                views.setTextViewText(R.id.clockTimer, "--:--")
            }

            val openIntent = Intent().apply {
                setClassName(
                    context.packageName,
                    "com.example.util.simpletimetracker.ui.MainActivity",
                )
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
            }
            val pendingOpen = PendingIntent.getActivity(
                context,
                appWidgetId,
                openIntent,
                PendingIntents.getFlags(),
            )
            views.setOnClickPendingIntent(R.id.btnClockOpen, pendingOpen)

            runCatching {
                appWidgetManager.updateAppWidget(appWidgetId, views)
            }
        }
    }
}
