package com.example.util.simpletimetracker.domain.record.interactor

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import javax.inject.Inject
import javax.inject.Singleton

/**
 * Shared one-shot toggle state for "Auffüllen" (fill gap) mode across tabs.
 * When active, starting an activity begins retroactively at the end of the
 * most recently tracked activity and deactivates the toggle once started.
 */
@Singleton
class FillGapModeInteractor @Inject constructor() {

    private val _isActive = MutableStateFlow(false)
    val isActive: StateFlow<Boolean> = _isActive.asStateFlow()

    fun toggle(): Boolean {
        val next = !_isActive.value
        _isActive.value = next
        return next
    }

    fun deactivate() {
        _isActive.value = false
    }
}
