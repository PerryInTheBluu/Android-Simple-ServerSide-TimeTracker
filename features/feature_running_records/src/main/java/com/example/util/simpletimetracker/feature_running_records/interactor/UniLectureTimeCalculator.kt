package com.example.util.simpletimetracker.feature_running_records.interactor

import java.util.Calendar
import java.util.TimeZone
import javax.inject.Inject

/**
 * Computes start and end timestamps for quick lecture logging from the Uni tab.
 * Between 08:00 and 18:00, starts within +/-10 minutes of quarter past (HH:05..HH:25)
 * snap to HH:15:00.000.
 */
class UniLectureTimeCalculator @Inject constructor() {

    data class LectureTimeRange(
        val startMillis: Long,
        val endMillis: Long,
    )

    fun calculate(
        nowMillis: Long,
        defaultDurationSeconds: Long,
        timeZone: TimeZone = TimeZone.getDefault(),
    ): LectureTimeRange {
        val calendar = Calendar.getInstance(timeZone).apply {
            timeInMillis = nowMillis
        }
        val hour = calendar.get(Calendar.HOUR_OF_DAY)
        val minute = calendar.get(Calendar.MINUTE)
        val startMillis = if (hour in ROUNDING_START_HOUR until ROUNDING_END_HOUR &&
            minute in QUARTER_PAST_MIN_MINUTE..QUARTER_PAST_MAX_MINUTE
        ) {
            calendar.apply {
                set(Calendar.MINUTE, QUARTER_PAST_TARGET_MINUTE)
                set(Calendar.SECOND, 0)
                set(Calendar.MILLISECOND, 0)
            }.timeInMillis
        } else {
            nowMillis
        }

        val durationSeconds = if (defaultDurationSeconds > 0L) {
            defaultDurationSeconds
        } else {
            DEFAULT_LECTURE_DURATION_SECONDS
        }
        return LectureTimeRange(
            startMillis = startMillis,
            endMillis = startMillis + durationSeconds * 1000L,
        )
    }

    companion object {
        private const val ROUNDING_START_HOUR = 8
        private const val ROUNDING_END_HOUR = 18
        private const val QUARTER_PAST_MIN_MINUTE = 5
        private const val QUARTER_PAST_MAX_MINUTE = 25
        private const val QUARTER_PAST_TARGET_MINUTE = 15
        const val DEFAULT_LECTURE_DURATION_SECONDS = 90L * 60L
    }
}
