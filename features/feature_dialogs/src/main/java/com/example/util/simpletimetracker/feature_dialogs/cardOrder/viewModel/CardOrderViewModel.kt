package com.example.util.simpletimetracker.feature_dialogs.cardOrder.viewModel

import androidx.lifecycle.LiveData
import androidx.lifecycle.MutableLiveData
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.example.util.simpletimetracker.core.mapper.CategoryViewDataMapper
import com.example.util.simpletimetracker.core.mapper.RecordTypeViewDataMapper
import com.example.util.simpletimetracker.domain.category.interactor.CategoryInteractor
import com.example.util.simpletimetracker.domain.notifications.interactor.LocalDataChangedBus
import com.example.util.simpletimetracker.domain.notifications.interactor.UpdateExternalViewsInteractor
import com.example.util.simpletimetracker.domain.prefs.interactor.PrefsInteractor
import com.example.util.simpletimetracker.domain.record.interactor.RemoveRunningRecordMediator
import com.example.util.simpletimetracker.domain.record.interactor.RunningRecordInteractor
import com.example.util.simpletimetracker.domain.recordTag.interactor.RecordTagInteractor
import com.example.util.simpletimetracker.domain.recordTag.model.CardTagOrder
import com.example.util.simpletimetracker.domain.recordType.interactor.RecordTypeInteractor
import com.example.util.simpletimetracker.domain.recordType.interactor.RemoveRecordTypeMediator
import com.example.util.simpletimetracker.domain.recordType.model.CardOrder
import com.example.util.simpletimetracker.feature_base_adapter.ViewHolderType
import com.example.util.simpletimetracker.feature_base_adapter.category.CategoryViewData
import com.example.util.simpletimetracker.feature_base_adapter.loader.LoaderViewData
import com.example.util.simpletimetracker.feature_base_adapter.recordType.RecordTypeViewData
import com.example.util.simpletimetracker.feature_dialogs.api.interactor.CardOrderChangedInteractor
import com.example.util.simpletimetracker.feature_views.GoalCheckmarkView
import com.example.util.simpletimetracker.navigation.params.screen.CardOrderDialogParams
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.launch
import javax.inject.Inject

@HiltViewModel
class CardOrderViewModel @Inject constructor(
    private val recordTypeInteractor: RecordTypeInteractor,
    private val categoryInteractor: CategoryInteractor,
    private val recordTagInteractor: RecordTagInteractor,
    private val prefsInteractor: PrefsInteractor,
    private val recordTypeViewDataMapper: RecordTypeViewDataMapper,
    private val categoryViewDataMapper: CategoryViewDataMapper,
    private val cardOrderChangedInteractor: CardOrderChangedInteractor,
    private val runningRecordInteractor: RunningRecordInteractor,
    private val removeRunningRecordMediator: RemoveRunningRecordMediator,
    private val removeRecordTypeMediator: RemoveRecordTypeMediator,
    private val externalViewsInteractor: UpdateExternalViewsInteractor,
) : ViewModel() {

    lateinit var extra: CardOrderDialogParams

    private val _viewData: MutableLiveData<List<ViewHolderType>> by lazy {
        MutableLiveData<List<ViewHolderType>>().apply {
            viewModelScope.launch {
                value = listOf(LoaderViewData())
                value = loadViewData()
            }
        }
    }
    val viewData: LiveData<List<ViewHolderType>> get() = _viewData

    private val _selectedCount = MutableLiveData(0)
    val selectedCount: LiveData<Int> get() = _selectedCount

    private val selectedIds = mutableSetOf<Long>()

    private fun isReorderEnabled(): Boolean = when (val type = extra.type) {
        is CardOrderDialogParams.Type.RecordType -> type.allowReorder
        is CardOrderDialogParams.Type.Category,
        is CardOrderDialogParams.Type.Tag,
        -> true
    }

    private fun isBulkManageEnabled(): Boolean =
        extra.type is CardOrderDialogParams.Type.RecordType

    fun onRecordTypeClick(
        item: RecordTypeViewData,
        currentList: List<ViewHolderType>,
    ) {
        if (!isBulkManageEnabled()) return
        val isSelected = if (selectedIds.contains(item.id)) {
            selectedIds.remove(item.id)
            false
        } else {
            selectedIds.add(item.id)
            true
        }
        _selectedCount.value = selectedIds.size

        val updatedList = currentList.map { viewHolder ->
            if (viewHolder is RecordTypeViewData && viewHolder.id == item.id) {
                viewHolder.copy(
                    checkStates = if (isSelected) {
                        listOf(GoalCheckmarkView.CheckState.GOAL_REACHED)
                    } else {
                        emptyList()
                    },
                    isComplete = isSelected,
                )
            } else {
                viewHolder
            }
        }
        _viewData.value = updatedList
    }

    fun onArchiveSelected(currentList: List<ViewHolderType>) {
        if (!isBulkManageEnabled()) return
        val ids = selectedIds.toList()
        if (ids.isEmpty()) return

        viewModelScope.launch {
            ids.forEach { id ->
                recordTypeInteractor.archive(id)
                runningRecordInteractor.get(id)?.let { runningRecord ->
                    removeRunningRecordMediator.removeWithRecordAdd(runningRecord)
                }
            }
            externalViewsInteractor.onTypeArchive()
            finishBulkUpdate(ids, currentList)
        }
    }

    fun onDeleteSelectedConfirmed(currentList: List<ViewHolderType>) {
        if (!isBulkManageEnabled()) return
        val ids = selectedIds.toList()
        if (ids.isEmpty()) return

        viewModelScope.launch {
            ids.forEach { id ->
                removeRunningRecordMediator.remove(id)
                removeRecordTypeMediator.remove(typeId = id, fromArchive = false)
            }
            finishBulkUpdate(ids, currentList)
        }
    }

    private suspend fun finishBulkUpdate(
        removedIds: List<Long>,
        currentList: List<ViewHolderType>,
    ) {
        val removedSet = removedIds.toSet()
        selectedIds.clear()
        _selectedCount.value = 0

        val remaining = currentList.filterNot { it is RecordTypeViewData && it.id in removedSet }
        _viewData.value = remaining
            .takeUnless { it.isEmpty() }
            ?: recordTypeViewDataMapper.mapToEmpty()

        cardOrderChangedInteractor.sendUpdate()
        LocalDataChangedBus.publish()
    }

    fun onDismiss(newList: List<ViewHolderType>) = MainScope().launch {
        if (!isReorderEnabled()) return@launch

        val dataIds: List<Long> = when (extra.type) {
            is CardOrderDialogParams.Type.RecordType -> {
                newList.filterIsInstance<RecordTypeViewData>().map { it.id }
            }
            is CardOrderDialogParams.Type.Category -> {
                newList.filterIsInstance<CategoryViewData.Category>().map { it.id }
            }
            is CardOrderDialogParams.Type.Tag -> {
                newList.filterIsInstance<CategoryViewData.Record>().map { it.id }
            }
        }
        val setter: suspend (Map<Long, Long>) -> Unit = when (extra.type) {
            is CardOrderDialogParams.Type.RecordType -> {
                {
                    prefsInteractor.setCardOrder(CardOrder.MANUAL)
                    prefsInteractor.setCardOrderManual(it)
                    cardOrderChangedInteractor.sendUpdate()
                }
            }
            is CardOrderDialogParams.Type.Category -> {
                {
                    prefsInteractor.setCategoryOrder(CardOrder.MANUAL)
                    prefsInteractor.setCategoryOrderManual(it)
                }
            }
            is CardOrderDialogParams.Type.Tag -> {
                {
                    prefsInteractor.setTagOrder(CardTagOrder.MANUAL)
                    prefsInteractor.setTagOrderManual(it)
                }
            }
        }

        dataIds
            .takeIf { it.isNotEmpty() }
            ?.mapIndexed { index, id -> id to index.toLong() }
            ?.toMap()
            ?.let {
                setter(it)
                LocalDataChangedBus.publish()
            }
    }

    private suspend fun loadViewData(): List<ViewHolderType> {
        return when (val type = extra.type) {
            is CardOrderDialogParams.Type.RecordType -> loadTypesViewData(type.order)
            is CardOrderDialogParams.Type.Category -> loadCategoriesViewData(type.order)
            is CardOrderDialogParams.Type.Tag -> loadTagsViewData(type.order)
        }
    }

    private suspend fun loadTypesViewData(
        initialOrder: CardOrder,
    ): List<ViewHolderType> {
        val numberOfCards: Int = prefsInteractor.getNumberOfCards()
        val isDarkTheme = prefsInteractor.getDarkMode()

        return recordTypeInteractor.getAll(initialOrder)
            .filter { !it.hidden }
            .takeUnless { it.isEmpty() }
            ?.map { type ->
                recordTypeViewDataMapper.map(
                    recordType = type,
                    numberOfCards = numberOfCards,
                    isDarkTheme = isDarkTheme,
                    checkStates = emptyList(),
                    isComplete = false,
                )
            }
            ?: recordTypeViewDataMapper.mapToEmpty()
    }

    private suspend fun loadCategoriesViewData(
        initialOrder: CardOrder,
    ): List<ViewHolderType> {
        val isDarkTheme = prefsInteractor.getDarkMode()

        return categoryInteractor.getAll(initialOrder)
            .takeUnless { it.isEmpty() }
            ?.map { category ->
                categoryViewDataMapper.mapCategory(
                    category = category,
                    isDarkTheme = isDarkTheme,
                )
            }
            ?: listOf(categoryViewDataMapper.mapToCategoriesEmpty())
    }

    private suspend fun loadTagsViewData(
        initialOrder: CardTagOrder,
    ): List<ViewHolderType> {
        val isDarkTheme = prefsInteractor.getDarkMode()
        val types = recordTypeInteractor.getAll().associateBy { it.id }

        return recordTagInteractor.getAll(initialOrder)
            .filter { !it.archived }
            .takeUnless { it.isEmpty() }
            ?.map { tag ->
                categoryViewDataMapper.mapRecordTag(
                    tag = tag,
                    types = types,
                    isDarkTheme = isDarkTheme,
                )
            }
            ?: listOf(categoryViewDataMapper.mapToRecordTagsEmpty())
    }
}
