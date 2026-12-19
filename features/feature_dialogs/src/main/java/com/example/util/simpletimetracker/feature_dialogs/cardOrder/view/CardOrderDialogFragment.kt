package com.example.util.simpletimetracker.feature_dialogs.cardOrder.view

import android.content.DialogInterface
import android.os.Bundle
import android.view.LayoutInflater
import android.view.ViewGroup
import androidx.core.view.isVisible
import androidx.fragment.app.viewModels
import androidx.recyclerview.widget.RecyclerView
import com.example.util.simpletimetracker.core.base.BaseBottomSheetFragment
import com.example.util.simpletimetracker.core.extension.onItemMoved
import com.example.util.simpletimetracker.core.extension.setFullScreen
import com.example.util.simpletimetracker.core.extension.setSkipCollapsed
import com.example.util.simpletimetracker.core.utils.ITEM_ALPHA_DEFAULT
import com.example.util.simpletimetracker.core.utils.ITEM_ALPHA_SELECTED
import com.example.util.simpletimetracker.core.utils.ITEM_SCALE_DEFAULT
import com.example.util.simpletimetracker.core.utils.ITEM_SCALE_SELECTED
import com.example.util.simpletimetracker.core.utils.fragmentArgumentDelegate
import com.example.util.simpletimetracker.feature_base_adapter.BaseRecyclerAdapter
import com.example.util.simpletimetracker.feature_base_adapter.category.createCategoryAdapterDelegate
import com.example.util.simpletimetracker.feature_base_adapter.empty.createEmptyAdapterDelegate
import com.example.util.simpletimetracker.feature_base_adapter.loader.createLoaderAdapterDelegate
import com.example.util.simpletimetracker.feature_base_adapter.recordType.createRecordTypeAdapterDelegate
import com.example.util.simpletimetracker.feature_dialogs.R as DialogsR
import com.example.util.simpletimetracker.feature_dialogs.cardOrder.viewModel.CardOrderViewModel
import com.example.util.simpletimetracker.feature_dialogs.databinding.CardOrderDialogFragmentBinding as Binding
import com.example.util.simpletimetracker.navigation.params.screen.ARGS_PARAMS
import com.example.util.simpletimetracker.navigation.params.screen.CardOrderDialogParams
import com.example.util.simpletimetracker.resources.R as resourcesR
import com.google.android.flexbox.FlexDirection
import com.google.android.flexbox.FlexWrap
import com.google.android.flexbox.FlexboxLayoutManager
import com.google.android.flexbox.JustifyContent
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import dagger.hilt.android.AndroidEntryPoint

@AndroidEntryPoint
class CardOrderDialogFragment : BaseBottomSheetFragment<Binding>() {

    override val inflater: (LayoutInflater, ViewGroup?, Boolean) -> Binding =
        Binding::inflate

    private val viewModel: CardOrderViewModel by viewModels()

    private val extra: CardOrderDialogParams by fragmentArgumentDelegate(
        key = ARGS_PARAMS, default = CardOrderDialogParams(),
    )

    private val isRecordTypeDialog: Boolean
        get() = extra.type is CardOrderDialogParams.Type.RecordType

    private val isReorderAllowed: Boolean
        get() = (extra.type as? CardOrderDialogParams.Type.RecordType)?.allowReorder ?: true

    private val viewDataAdapter: BaseRecyclerAdapter by lazy {
        val onItemClick = if (isRecordTypeDialog) {
            { item: com.example.util.simpletimetracker.feature_base_adapter.recordType.RecordTypeViewData ->
                viewModel.onRecordTypeClick(item, viewDataAdapter.currentList)
            }
        } else {
            null
        }
        BaseRecyclerAdapter(
            createEmptyAdapterDelegate(),
            createRecordTypeAdapterDelegate(onItemClick = onItemClick),
            createCategoryAdapterDelegate(),
            createLoaderAdapterDelegate(),
        )
    }

    override fun onDismiss(dialog: DialogInterface) {
        super.onDismiss(dialog)
        viewModel.onDismiss(viewDataAdapter.currentList)
    }

    override fun initDialog() {
        setSkipCollapsed()
        setFullScreen()
    }

    override fun initUi() {
        val hintRes = when {
            isRecordTypeDialog && isReorderAllowed -> resourcesR.string.card_order_hint_with_select
            isRecordTypeDialog && !isReorderAllowed -> resourcesR.string.card_order_select_hint
            else -> resourcesR.string.card_order_hint
        }
        binding.tvCardOrderHint.setText(hintRes)

        binding.rvCardOrderContainer.apply {
            layoutManager = FlexboxLayoutManager(requireContext()).apply {
                flexDirection = FlexDirection.ROW
                justifyContent = JustifyContent.CENTER
                flexWrap = FlexWrap.WRAP
            }
            adapter = viewDataAdapter
        }
    }

    override fun initUx() {
        if (isReorderAllowed) {
            binding.rvCardOrderContainer.onItemMoved(
                onSelected = ::setItemSelected,
                onClear = ::setItemUnselected,
            )
        }
        binding.btnCardOrderArchive.setOnClickListener {
            viewModel.onArchiveSelected(viewDataAdapter.currentList)
        }
        binding.btnCardOrderDelete.setOnClickListener {
            val count = viewModel.selectedCount.value ?: 0
            if (count <= 0) return@setOnClickListener
            MaterialAlertDialogBuilder(requireContext(), DialogsR.style.AlertDialogRounded)
                .setTitle(getString(resourcesR.string.card_order_delete_confirm_title, count))
                .setMessage(getString(resourcesR.string.card_order_delete_confirm_message))
                .setPositiveButton(resourcesR.string.archive_dialog_delete) { _, _ ->
                    viewModel.onDeleteSelectedConfirmed(viewDataAdapter.currentList)
                }
                .setNegativeButton(resourcesR.string.cancel, null)
                .show()
        }
    }

    private fun setItemSelected(viewHolder: RecyclerView.ViewHolder?) = viewHolder?.run {
        itemView.alpha = ITEM_ALPHA_SELECTED
        itemView.scaleX = ITEM_SCALE_SELECTED
        itemView.scaleY = ITEM_SCALE_SELECTED
    } ?: Unit

    private fun setItemUnselected(viewHolder: RecyclerView.ViewHolder) = viewHolder.run {
        itemView.alpha = ITEM_ALPHA_DEFAULT
        itemView.scaleX = ITEM_SCALE_DEFAULT
        itemView.scaleY = ITEM_SCALE_DEFAULT
    }

    override fun initViewModel(): Unit = with(viewModel) {
        extra = this@CardOrderDialogFragment.extra
        viewData.observe(viewDataAdapter::replace)
        selectedCount.observe { count ->
            binding.containerCardOrderActions.isVisible = isRecordTypeDialog && count > 0
            binding.btnCardOrderArchive.text = getString(resourcesR.string.card_order_archive_action, count)
            binding.btnCardOrderDelete.text = getString(resourcesR.string.card_order_delete_action, count)
        }
    }

    companion object {
        fun createBundle(data: CardOrderDialogParams): Bundle = Bundle().apply {
            putParcelable(ARGS_PARAMS, data)
        }
    }
}
