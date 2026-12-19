package com.example.util.simpletimetracker.feature_goals.viewModel

import org.junit.Assert.assertEquals
import org.junit.Test

class GoalsViewModelEctsTest {

    @Test
    fun `ectsToTargetSeconds converts decimal and whole ECTS values accurately`() {
        assertEquals(270_000L, GoalsViewModel.ectsToTargetSeconds(2.5))
        assertEquals(540_000L, GoalsViewModel.ectsToTargetSeconds(5.0))
        assertEquals(486_000L, GoalsViewModel.ectsToTargetSeconds(4.5))
        assertEquals(810_000L, GoalsViewModel.ectsToTargetSeconds(7.5))
        assertEquals(0L, GoalsViewModel.ectsToTargetSeconds(0.0))
    }
}
