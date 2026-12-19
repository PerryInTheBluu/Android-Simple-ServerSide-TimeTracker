package com.example.util.simpletimetracker.ui

import androidx.lifecycle.MediatorLiveData
import androidx.lifecycle.viewModelScope
import com.example.util.simpletimetracker.core.base.BaseViewModel
import com.example.util.simpletimetracker.core.base.SingleLiveEvent
import com.example.util.simpletimetracker.core.extension.set
import com.example.util.simpletimetracker.core.repo.AutomaticBackupRepo
import com.example.util.simpletimetracker.core.repo.AutomaticExportRepo
import com.example.util.simpletimetracker.core.repo.DataEditRepo
import com.example.util.simpletimetracker.core.repo.FileWorkRepo
import com.example.util.simpletimetracker.data_sync.engine.SyncEngine
import com.example.util.simpletimetracker.data_sync.engine.SyncUpdateNotice
import com.example.util.simpletimetracker.data_sync.work.SyncScheduler
import com.example.util.simpletimetracker.domain.extension.orFalse
import com.example.util.simpletimetracker.domain.notifications.interactor.UpdateExternalViewsInteractor
import com.example.util.simpletimetracker.feature_settings.viewModel.delegate.SettingsFileWorkDelegate
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.launch

@HiltViewModel
class MainActivityViewModel @Inject constructor(
    private val dataEditRepo: DataEditRepo,
    private val automaticBackupRepo: AutomaticBackupRepo,
    private val automaticExportRepo: AutomaticExportRepo,
    private val fileWorkRepo: FileWorkRepo,
    private val settingsFileWorkDelegate: SettingsFileWorkDelegate,
    private val syncScheduler: SyncScheduler,
    private val externalViewsInteractor: UpdateExternalViewsInteractor,
    private val syncEngine: SyncEngine,
) : BaseViewModel() {

    val progressVisibility: MediatorLiveData<Boolean> = MediatorLiveData<Boolean>().apply {
        addSource(automaticBackupRepo.inProgress) { updateProgress() }
        addSource(automaticExportRepo.inProgress) { updateProgress() }
        addSource(dataEditRepo.inProgress) { updateProgress() }
        addSource(fileWorkRepo.inProgress) { updateProgress() }
    }

    val updateNoticeEvent: SingleLiveEvent<SyncUpdateNotice> = SingleLiveEvent()

    private var lastPromptedVersionCode: Int? = null
    private var lastPromptedRequired: Boolean = false

    init {
        viewModelScope.launch {
            syncEngine.updateNotice.collect { notice ->
                if (notice == null) {
                    lastPromptedVersionCode = null
                    lastPromptedRequired = false
                    return@collect
                }
                val isNewVersion = notice.latestVersionCode != lastPromptedVersionCode
                val escalatedToRequired = notice.updateRequired && !lastPromptedRequired
                if (isNewVersion || escalatedToRequired) {
                    lastPromptedVersionCode = notice.latestVersionCode
                    lastPromptedRequired = notice.updateRequired
                    updateNoticeEvent.set(notice)
                }
            }
        }
    }

    fun onVisible() {
        settingsFileWorkDelegate.onAppVisible()
        // Re-anchor notification chronometers and widgets on resume (after Doze/sleep/midnight).
        viewModelScope.launch {
            externalViewsInteractor.onAppVisible()
        }
        syncEngine.updateNotice.value?.let { notice ->
            if (notice.updateRequired) {
                updateNoticeEvent.set(notice)
            }
        }
        // Pick up remote changes quickly when the app comes to the front;
        // the engine skips the run if a sync is already in progress.
        syncScheduler.syncNow()
    }

    private fun updateProgress() {
        val visible = dataEditRepo.inProgress.value.orFalse() ||
            automaticBackupRepo.inProgress.value.orFalse() ||
            automaticExportRepo.inProgress.value.orFalse() ||
            fileWorkRepo.inProgress.value.orFalse()

        progressVisibility.set(visible)
        // Here to check that if automatic update finishes with error while app is opened.
        settingsFileWorkDelegate.onFileWork()
    }
}
