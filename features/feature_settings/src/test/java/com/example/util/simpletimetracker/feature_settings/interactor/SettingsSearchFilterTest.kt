package com.example.util.simpletimetracker.feature_settings.interactor

import com.example.util.simpletimetracker.feature_base_adapter.empty.EmptyViewData
import com.example.util.simpletimetracker.feature_settings.api.SettingsBlock
import com.example.util.simpletimetracker.feature_settings.views.SettingsBottomViewData
import com.example.util.simpletimetracker.feature_settings.views.SettingsCheckboxViewData
import com.example.util.simpletimetracker.feature_settings.views.SettingsCollapseViewData
import com.example.util.simpletimetracker.feature_settings.views.SettingsSelectorViewData
import com.example.util.simpletimetracker.feature_settings.views.SettingsSpinnerEvenViewData
import com.example.util.simpletimetracker.feature_settings.views.SettingsSpinnerViewData
import com.example.util.simpletimetracker.feature_settings.views.SettingsTopViewData
import com.example.util.simpletimetracker.feature_views.spinner.CustomSpinner
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class SettingsSearchFilterTest {

    private val filter = SettingsSearchFilter()

    private fun sampleSections() = listOf(
        listOf(
            SettingsTopViewData(SettingsBlock.MainTop),
            SettingsCheckboxViewData(
                block = SettingsBlock.AllowMultitasking,
                title = "Multitasking erlauben",
                subtitle = "Mehrere Aktivitäten gleichzeitig",
                isChecked = true,
            ),
            SettingsBottomViewData(SettingsBlock.MainBottom),
        ),
        listOf(
            SettingsTopViewData(SettingsBlock.AdditionalTop),
            SettingsCollapseViewData(
                block = SettingsBlock.AdditionalCollapse,
                title = "Zusätzlich",
                opened = false,
                iconResId = 0,
                iconColor = 0,
            ),
            SettingsCheckboxViewData(
                block = SettingsBlock.AdditionalStudyBtAudioAttenuation,
                title = "Uni-Tab: Lautstärke-Button",
                subtitle = "Manuelle Absenkung im Uni-Tab",
                isChecked = true,
            ),
            SettingsSpinnerEvenViewData(
                data = SettingsSpinnerViewData(
                    block = SettingsBlock.AdditionalStudyAudioGainDb,
                    title = "Absenkung",
                    value = "-20 dB",
                    items = listOf(
                        CustomSpinner.CustomSpinnerTextItem("-10 dB"),
                        CustomSpinner.CustomSpinnerTextItem("-20 dB"),
                        CustomSpinner.CustomSpinnerTextItem("-30 dB"),
                    ),
                    selectedPosition = 1,
                    processSameItemSelected = false,
                ),
            ),
            SettingsSelectorViewData(
                block = SettingsBlock.AdditionalIgnoreShort,
                title = "Kurze Einträge ignorieren",
                subtitle = "Dauer festlegen",
                selectedValue = "Deaktiviert",
            ),
            SettingsBottomViewData(SettingsBlock.AdditionalBottom),
        ),
    )

    @Test
    fun `blank query returns flattened sections unchanged`() {
        val sections = sampleSections()
        val result = filter.filter(sections, "   ", "Keine Treffer")
        assertEquals(sections.flatten(), result)
    }

    @Test
    fun `multi-token query matches across title, subtitle, section title and spinner items`() {
        val sections = sampleSections()
        val bySpinnerOption = filter.filter(sections, "absenkung -30", "Keine Treffer")
        assertTrue(bySpinnerOption.any { it is SettingsSpinnerEvenViewData })
        assertTrue(bySpinnerOption.none { it is SettingsSelectorViewData })
        assertTrue(bySpinnerOption.none { (it as? SettingsTopViewData)?.block == SettingsBlock.MainTop })

        val bySectionPlusItem = filter.filter(sections, "zusätzlich kurze", "Keine Treffer")
        assertTrue(bySectionPlusItem.any { (it as? SettingsSelectorViewData)?.block == SettingsBlock.AdditionalIgnoreShort })
        assertEquals(
            true,
            (bySectionPlusItem.firstOrNull { it is SettingsCollapseViewData } as? SettingsCollapseViewData)?.opened,
        )
    }

    @Test
    fun `matching collapse header includes all items in section and preserves framing`() {
        val sections = sampleSections()
        val result = filter.filter(sections, "zusätzlich", "Keine Treffer")

        assertEquals(6, result.size)
        assertTrue(result.first() is SettingsTopViewData)
        assertTrue(result.last() is SettingsBottomViewData)
        assertTrue((result[1] as SettingsCollapseViewData).opened)
    }

    @Test
    fun `non-matching query returns single EmptyViewData`() {
        val result = filter.filter(sampleSections(), "nichtvorhanden xyz", "Keine passenden Einstellungen gefunden")
        assertEquals(listOf(EmptyViewData(message = "Keine passenden Einstellungen gefunden")), result)
    }
}
