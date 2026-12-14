package com.example.util.simpletimetracker.feature_settings.interactor

import com.example.util.simpletimetracker.feature_base_adapter.ViewHolderType
import com.example.util.simpletimetracker.feature_base_adapter.empty.EmptyViewData
import com.example.util.simpletimetracker.feature_settings.views.SettingsBottomViewData
import com.example.util.simpletimetracker.feature_settings.views.SettingsCheckboxViewData
import com.example.util.simpletimetracker.feature_settings.views.SettingsCheckboxWithButtonViewData
import com.example.util.simpletimetracker.feature_settings.views.SettingsCheckboxWithIconViewData
import com.example.util.simpletimetracker.feature_settings.views.SettingsCheckboxWithRangeViewData
import com.example.util.simpletimetracker.feature_settings.views.SettingsCollapseViewData
import com.example.util.simpletimetracker.feature_settings.views.SettingsHintViewData
import com.example.util.simpletimetracker.feature_settings.views.SettingsRangeViewData
import com.example.util.simpletimetracker.feature_settings.views.SettingsSelectorViewData
import com.example.util.simpletimetracker.feature_settings.views.SettingsSelectorWithButtonViewData
import com.example.util.simpletimetracker.feature_settings.views.SettingsSpinnerEvenViewData
import com.example.util.simpletimetracker.feature_settings.views.SettingsSpinnerNotCheckableViewData
import com.example.util.simpletimetracker.feature_settings.views.SettingsSpinnerViewData
import com.example.util.simpletimetracker.feature_settings.views.SettingsSpinnerWithButtonViewData
import com.example.util.simpletimetracker.feature_settings.views.SettingsTextViewData
import com.example.util.simpletimetracker.feature_settings.views.SettingsTextWithButtonViewData
import com.example.util.simpletimetracker.feature_settings.views.SettingsTextWithIconViewData
import com.example.util.simpletimetracker.feature_settings.views.SettingsTopViewData
import com.example.util.simpletimetracker.feature_settings.views.SettingsTranslatorViewData
import com.example.util.simpletimetracker.feature_settings.views.SettingsWeekdaysViewData
import com.example.util.simpletimetracker.feature_views.spinner.CustomSpinner
import javax.inject.Inject

class SettingsSearchFilter @Inject constructor() {

    fun filter(
        sections: List<List<ViewHolderType>>,
        query: String,
        emptyMessage: String,
    ): List<ViewHolderType> {
        val tokens = query
            .trim()
            .lowercase()
            .split(WHITESPACE_REGEX)
            .filter { it.isNotEmpty() }

        if (tokens.isEmpty()) {
            return sections.flatten()
        }

        val filtered = mutableListOf<ViewHolderType>()
        for (section in sections) {
            val top = section.firstOrNull { it is SettingsTopViewData }
            val bottom = section.lastOrNull { it is SettingsBottomViewData }
            val collapseHeader = section.firstOrNull { it is SettingsCollapseViewData } as? SettingsCollapseViewData
            val sectionTitle = collapseHeader?.title.orEmpty()
            val contentItems = section.filterNot {
                it is SettingsTopViewData || it is SettingsBottomViewData || it is SettingsCollapseViewData
            }

            val sectionHeaderMatches = sectionTitle.isNotEmpty() && matchesAllTokens(sectionTitle, tokens)
            val matchedItems = if (sectionHeaderMatches) {
                contentItems
            } else {
                contentItems.filter { item ->
                    val haystack = "${extractSearchableText(item)} $sectionTitle"
                    matchesAllTokens(haystack, tokens)
                }
            }

            if (matchedItems.isNotEmpty()) {
                top?.let(filtered::add)
                collapseHeader?.copy(opened = true, dividerIsVisible = true)?.let(filtered::add)
                filtered.addAll(matchedItems)
                bottom?.let(filtered::add)
            }
        }

        return if (filtered.isEmpty()) {
            listOf(EmptyViewData(message = emptyMessage))
        } else {
            filtered
        }
    }

    private fun matchesAllTokens(
        haystack: String,
        tokens: List<String>,
    ): Boolean {
        val lower = haystack.lowercase()
        return tokens.all { token -> token in lower }
    }

    private fun extractSearchableText(item: ViewHolderType): String = when (item) {
        is SettingsCheckboxViewData -> "${item.title} ${item.subtitle}"
        is SettingsCheckboxWithButtonViewData -> "${item.data.title} ${item.data.subtitle}"
        is SettingsCheckboxWithIconViewData -> "${item.data.title} ${item.data.subtitle}"
        is SettingsCheckboxWithRangeViewData -> "${item.title} ${item.subtitle}"
        is SettingsTextViewData -> "${item.title} ${item.subtitle} ${item.hint}"
        is SettingsTextWithButtonViewData -> "${item.data.title} ${item.data.subtitle} ${item.data.hint}"
        is SettingsTextWithIconViewData -> "${item.data.title} ${item.data.subtitle} ${item.data.hint}"
        is SettingsSelectorViewData -> "${item.title} ${item.subtitle} ${item.selectedValue}"
        is SettingsSelectorWithButtonViewData -> "${item.data.title} ${item.data.subtitle} ${item.data.selectedValue}"
        is SettingsSpinnerViewData -> extractSpinnerText(item)
        is SettingsSpinnerEvenViewData -> extractSpinnerText(item.data)
        is SettingsSpinnerNotCheckableViewData -> extractSpinnerText(item.data)
        is SettingsSpinnerWithButtonViewData -> extractSpinnerText(item.data)
        is SettingsRangeViewData -> "${item.title} ${item.start} ${item.end}"
        is SettingsWeekdaysViewData -> "${item.title} ${item.subtitle}"
        is SettingsHintViewData -> item.text.toString()
        is SettingsTranslatorViewData -> "${item.translator} ${item.language.orEmpty()}"
        else -> ""
    }

    private fun extractSpinnerText(spinner: SettingsSpinnerViewData): String {
        val options = spinner.items
            .filterIsInstance<CustomSpinner.CustomSpinnerTextItem>()
            .joinToString(" ") { it.text }
        return "${spinner.title} ${spinner.value} $options"
    }

    companion object {
        private val WHITESPACE_REGEX = Regex("\\s+")
    }
}
