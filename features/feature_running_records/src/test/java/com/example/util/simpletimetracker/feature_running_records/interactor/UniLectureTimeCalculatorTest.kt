package com.example.util.simpletimetracker.feature_running_records.interactor

import org.junit.Assert.assertEquals
import org.junit.Test
import java.util.Calendar
import java.util.TimeZone

class UniLectureTimeCalculatorTest {

    private val calculator = UniLectureTimeCalculator()
    private val utc = TimeZone.getTimeZone("UTC")

    private fun millisAt(hour: Int, minute: Int, second: Int = 0): Long {
        return Calendar.getInstance(utc).apply {
            set(2026, Calendar.DECEMBER, 15, hour, minute, second)
            set(Calendar.MILLISECOND, 0)
        }.timeInMillis
    }

    @Test
    fun `08_11 snaps forward to 08_15 until 09_45`() {
        val now = millisAt(8, 11, 20)
        val result = calculator.calculate(
            nowMillis = now,
            defaultDurationSeconds = 0L,
            timeZone = utc,
        )
        assertEquals(millisAt(8, 15, 0), result.startMillis)
        assertEquals(millisAt(9, 45, 0), result.endMillis)
    }

    @Test
    fun `08_20 snaps to 08_15 until 09_45 with default fallback duration`() {
        val result = calculator.calculate(
            nowMillis = millisAt(8, 20, 35),
            defaultDurationSeconds = 0L,
            timeZone = utc,
        )
        assertEquals(millisAt(8, 15, 0), result.startMillis)
        assertEquals(millisAt(9, 45, 0), result.endMillis)
    }

    @Test
    fun `quarter past boundaries 08_05 and 08_25 snap to 08_15`() {
        val lower = calculator.calculate(millisAt(8, 5, 0), 0L, utc)
        assertEquals(millisAt(8, 15, 0), lower.startMillis)
        assertEquals(millisAt(9, 45, 0), lower.endMillis)

        val upper = calculator.calculate(millisAt(8, 25, 59), 0L, utc)
        assertEquals(millisAt(8, 15, 0), upper.startMillis)
        assertEquals(millisAt(9, 45, 0), upper.endMillis)
    }

    @Test
    fun `times outside plus-minus 10 minutes around quarter past stay unrounded`() {
        val before = calculator.calculate(millisAt(8, 4, 0), 0L, utc)
        assertEquals(millisAt(8, 4, 0), before.startMillis)
        assertEquals(millisAt(9, 34, 0), before.endMillis)

        val after = calculator.calculate(millisAt(8, 26, 0), 0L, utc)
        assertEquals(millisAt(8, 26, 0), after.startMillis)
        assertEquals(millisAt(9, 56, 0), after.endMillis)

        val exactHour = calculator.calculate(millisAt(9, 0, 0), 0L, utc)
        assertEquals(millisAt(9, 0, 0), exactHour.startMillis)
        assertEquals(millisAt(10, 30, 0), exactHour.endMillis)
    }

    @Test
    fun `rounding applies only between 08_00 and 18_00`() {
        val early = calculator.calculate(millisAt(7, 15, 0), 0L, utc)
        assertEquals(millisAt(7, 15, 0), early.startMillis)
        assertEquals(millisAt(8, 45, 0), early.endMillis)

        val lateAfternoon = calculator.calculate(millisAt(17, 20, 0), 0L, utc)
        assertEquals(millisAt(17, 15, 0), lateAfternoon.startMillis)
        assertEquals(millisAt(18, 45, 0), lateAfternoon.endMillis)

        val evening = calculator.calculate(millisAt(18, 20, 0), 0L, utc)
        assertEquals(millisAt(18, 20, 0), evening.startMillis)
        assertEquals(millisAt(19, 50, 0), evening.endMillis)
    }

    @Test
    fun `custom defaultDurationSeconds overrides 90 minute fallback`() {
        val result = calculator.calculate(
            nowMillis = millisAt(10, 18, 0),
            defaultDurationSeconds = 45L * 60L,
            timeZone = utc,
        )
        assertEquals(millisAt(10, 15, 0), result.startMillis)
        assertEquals(millisAt(11, 0, 0), result.endMillis)
    }
}
