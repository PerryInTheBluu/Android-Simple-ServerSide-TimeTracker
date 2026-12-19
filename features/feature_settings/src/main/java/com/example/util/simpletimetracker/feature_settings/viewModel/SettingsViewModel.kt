package com.example.util.simpletimetracker.feature_settings.viewModel

import androidx.lifecycle.LiveData
import androidx.lifecycle.MutableLiveData
import androidx.lifecycle.viewModelScope
import com.example.util.simpletimetracker.core.base.BaseViewModel
import com.example.util.simpletimetracker.core.base.SingleLiveEvent
import com.example.util.simpletimetracker.core.extension.lazySuspend
import com.example.util.simpletimetracker.core.extension.set
import com.example.util.simpletimetracker.core.model.NavigationTab
import com.example.util.simpletimetracker.core.repo.ResourceRepo
import com.example.util.simpletimetracker.domain.darkMode.interactor.ThemeChangedInteractor
import com.example.util.simpletimetracker.domain.record.model.Range
import com.example.util.simpletimetracker.domain.statistics.interactor.SettingsDataUpdateInteractor
import com.example.util.simpletimetracker.feature_base_adapter.ViewHolderType
import com.example.util.simpletimetracker.feature_settings.R
import com.example.util.simpletimetracker.feature_settings.api.SettingsBlock
import com.example.util.simpletimetracker.feature_settings.interactor.SettingsSearchFilter
import com.example.util.simpletimetracker.feature_settings.interactor.SettingsViewModelDelegatesProvider
import com.example.util.simpletimetracker.feature_settings.model.OptionsContent
import com.example.util.simpletimetracker.feature_settings.viewModel.delegate.SettingsParent
import com.example.util.simpletimetracker.feature_settings.viewModel.delegate.SettingsUiDelegated
import com.example.util.simpletimetracker.navigation.Router
import com.example.util.simpletimetracker.navigation.params.screen.SettingsOptionsParams
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import javax.inject.Inject

@HiltViewModel
class SettingsViewModel @Inject constructor(
    private val router: Router,
    private val delegatesList: SettingsViewModelDelegatesProvider,
    private val settingsDataUpdateInteractor: SettingsDataUpdateInteractor,
    private val themeChangedInteractor: ThemeChangedInteractor,
    private val resourceRepo: ResourceRepo,
    private val settingsSearchFilter: SettingsSearchFilter,
) : BaseViewModel(),
    SettingsUiDelegated by delegatesList,
    SettingsParent {

    // Avoids declaration clash.
    private val additionalDelegate by delegatesList::additionalDelegate
    private val mainDelegate by delegatesList::mainDelegate
    private val syncDelegate by delegatesList::syncDelegate

    val content: LiveData<List<ViewHolderType>> by lazySuspend { loadContent() }
    val optionsContent: LiveData<List<ViewHolderType>> = MutableLiveData()
    val resetScreen: SingleLiveEvent<Unit> = SingleLiveEvent()
    val keepScreenOnCheckbox: LiveData<Boolean> by additionalDelegate::keepScreenOnCheckbox
    val themeChanged: SingleLiveEvent<Boolean> by mainDelegate::themeChanged

    private var activeOptionsContent: OptionsContent? = null
    private var searchQuery: String = ""
    private var searchJob: Job? = null

    init {
        delegatesList.delegates.forEach { it.init(this) }
        subscribeToUpdates()
    }

    override fun onCleared() {
        delegatesList.clear()
        super.onCleared()
    }

    fun onVisible() {
        // Update can come from quick settings widget.
        // Update can come from system settings.
        // Need to update card order because it changes on card order dialog.
        // Update after day changes.
        viewModelScope.launch { updateContent() }
    }

    fun onSearchChange(query: String) {
        if (query == searchQuery) return
        searchQuery = query
        searchJob?.cancel()
        searchJob = viewModelScope.launch {
            if (query.isNotBlank()) delay(SEARCH_DEBOUNCE_MS)
            updateContent()
        }
    }

    override fun onBlockClicked(block: SettingsBlock) {
        if (searchQuery.isNotBlank() && block in COLLAPSE_BLOCKS) {
            return
        }
        delegatesList.onBlockClicked(block)
    }

    fun onTabReselected(tab: NavigationTab?) {
        if (tab is NavigationTab.Settings) resetScreen.set(Unit)
    }

    fun onSyncServerSaved(url: String, username: String, password: String) = viewModelScope.launch {
        syncDelegate.onSyncServerSaved(url, username, password)
    }

    fun onSyncConflictsCleared() = viewModelScope.launch {
        syncDelegate.onSyncConflictsCleared()
    }

    fun onCalendarSubscriptionSaved(id: String, name: String, url: String, color: String, enabled: Boolean) = viewModelScope.launch {
        mainDelegate.onCalendarSubscriptionSaved(id, name, url, color, enabled)
    }

    fun onCalendarSubscriptionDeleted(id: String) = viewModelScope.launch {
        mainDelegate.onCalendarSubscriptionDeleted(id)
    }

    fun onCustomRangeSelected(range: Range) = viewModelScope.launch {
        additionalDelegate.onCustomRangeSelected(range)
    }

    fun onResetScreen() = viewModelScope.launch {
        searchJob?.cancel()
        searchQuery = ""
        delegatesList.collapse()
        updateContent()
    }

    fun onThemeChanged() = viewModelScope.launch {
        themeChangedInteractor.send()
    }

    override suspend fun updateContent() {
        content.set(loadContent())
        optionsContent.set(loadOptionsContent())
    }

    override fun openOptions(content: OptionsContent) {
        viewModelScope.launch {
            activeOptionsContent = content
            optionsContent.set(loadOptionsContent())
            router.navigate(SettingsOptionsParams)
        }
    }

    private fun subscribeToUpdates() = viewModelScope.launch {
        settingsDataUpdateInteractor.dataUpdated.collect { updateContent() }
    }

    private suspend fun loadContent(): List<ViewHolderType> {
        return if (searchQuery.isBlank()) {
            delegatesList.loadContent()
        } else {
            settingsSearchFilter.filter(
                sections = delegatesList.loadSections(forceExpand = true),
                query = searchQuery,
                emptyMessage = resourceRepo.getString(R.string.settings_search_empty),
            )
        }
    }

    private suspend fun loadOptionsContent(): List<ViewHolderType> {
        val content = activeOptionsContent ?: return emptyList()
        return delegatesList.loadOptionsContent(content)
    }

    companion object {
        private const val SEARCH_DEBOUNCE_MS = 150L
        private val COLLAPSE_BLOCKS = setOf(
            SettingsBlock.NotificationsCollapse,
            SettingsBlock.AdditionalCollapse,
            SettingsBlock.DisplayCollapse,
            SettingsBlock.BackupCollapse,
            SettingsBlock.ExportCollapse,
        )
    }
}
