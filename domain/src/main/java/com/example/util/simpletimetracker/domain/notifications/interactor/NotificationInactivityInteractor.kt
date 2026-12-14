package com.example.util.simpletimetracker.domain.notifications.interactor

interface NotificationInactivityInteractor {

    suspend fun checkAndSchedule()

    suspend fun checkAndRescheduleIfCovered()

    fun cancel()

    suspend fun show()
}