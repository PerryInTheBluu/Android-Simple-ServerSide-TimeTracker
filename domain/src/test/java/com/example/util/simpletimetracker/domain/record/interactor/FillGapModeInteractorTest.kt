package com.example.util.simpletimetracker.domain.record.interactor

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class FillGapModeInteractorTest {

    @Test
    fun `toggle flips state and deactivate resets to false`() {
        val interactor = FillGapModeInteractor()
        assertFalse(interactor.isActive.value)

        assertTrue(interactor.toggle())
        assertTrue(interactor.isActive.value)

        assertFalse(interactor.toggle())
        assertFalse(interactor.isActive.value)

        assertTrue(interactor.toggle())
        assertTrue(interactor.isActive.value)
        interactor.deactivate()
        assertFalse(interactor.isActive.value)
    }
}
