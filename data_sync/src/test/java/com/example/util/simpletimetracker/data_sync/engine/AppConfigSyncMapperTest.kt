package com.example.util.simpletimetracker.data_sync.engine

import android.content.Context
import android.content.SharedPreferences
import android.content.res.Configuration
import android.content.res.Resources
import com.example.util.simpletimetracker.data_local.backup.BackupPrefsRepo
import com.example.util.simpletimetracker.data_local.prefs.PrefsRepoImpl
import com.example.util.simpletimetracker.domain.activityFilter.model.ActivityFilter
import com.example.util.simpletimetracker.domain.activityFilter.repo.ActivityFilterRepo
import com.example.util.simpletimetracker.domain.activityReminder.model.ActivityReminderOverride
import com.example.util.simpletimetracker.domain.activityReminder.repo.ActivityReminderOverrideRepo
import com.example.util.simpletimetracker.domain.activitySuggestion.model.ActivitySuggestion
import com.example.util.simpletimetracker.domain.activitySuggestion.repo.ActivitySuggestionRepo
import com.example.util.simpletimetracker.domain.color.model.AppColor
import com.example.util.simpletimetracker.domain.complexRule.model.ComplexRule
import com.example.util.simpletimetracker.domain.complexRule.repo.ComplexRuleRepo
import com.example.util.simpletimetracker.domain.daysOfWeek.model.DayOfWeek
import com.example.util.simpletimetracker.domain.favourite.model.FavouriteColor
import com.example.util.simpletimetracker.domain.favourite.model.FavouriteComment
import com.example.util.simpletimetracker.domain.favourite.model.FavouriteIcon
import com.example.util.simpletimetracker.domain.favourite.model.RecordTypeToFavouriteComment
import com.example.util.simpletimetracker.domain.favourite.repo.FavouriteColorRepo
import com.example.util.simpletimetracker.domain.favourite.repo.FavouriteCommentRepo
import com.example.util.simpletimetracker.domain.favourite.repo.FavouriteIconRepo
import com.example.util.simpletimetracker.domain.favourite.repo.RecordTypeToFavouriteCommentRepo
import com.example.util.simpletimetracker.domain.record.model.RecordBase
import com.example.util.simpletimetracker.domain.record.model.RecordTimerEvent
import com.example.util.simpletimetracker.domain.recordShortcut.model.RecordShortcut
import com.example.util.simpletimetracker.domain.recordShortcut.repo.RecordShortcutRepo
import com.example.util.simpletimetracker.domain.recordTag.repo.RecordShortcutToRecordTagRepo
import com.example.util.simpletimetracker.domain.recordType.model.RecordType
import com.example.util.simpletimetracker.domain.recordType.model.RecordTypeGoal
import com.example.util.simpletimetracker.domain.recordType.repo.RecordTypeGoalRepo
import com.example.util.simpletimetracker.domain.recordType.repo.RecordTypeRepo
import com.example.util.simpletimetracker.domain.scheduledReminder.model.ScheduledReminder
import com.example.util.simpletimetracker.domain.scheduledReminder.repo.ScheduledReminderRepo
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.mockito.kotlin.any
import org.mockito.kotlin.doAnswer
import org.mockito.kotlin.mock

class AppConfigSyncMapperTest {

    private class FakeLookup(
        private val toSync: Map<Pair<String, Long>, String>,
    ) : SyncIdLookup {
        private val toLocal = toSync.entries.associate { (k, v) -> (k.first to v) to k.second }
        override fun existingSyncId(entityType: String, localId: Long): String? = toSync[entityType to localId]
        override fun localIdOf(entityType: String, syncId: String): Long? = toLocal[entityType to syncId]
    }

    private fun inMemoryPrefs(): SharedPreferences {
        val data = mutableMapOf<String, Any?>()
        val prefs = mock<SharedPreferences>()
        val editor = mock<SharedPreferences.Editor>()

        doAnswer { inv ->
            data[inv.getArgument(0)] = inv.getArgument<Boolean>(1)
            editor
        }.`when`(editor).putBoolean(any(), any())
        doAnswer { inv ->
            data[inv.getArgument(0)] = inv.getArgument<Int>(1)
            editor
        }.`when`(editor).putInt(any(), any())
        doAnswer { inv ->
            data[inv.getArgument(0)] = inv.getArgument<Long>(1)
            editor
        }.`when`(editor).putLong(any(), any())
        doAnswer { inv ->
            data[inv.getArgument(0)] = inv.getArgument<String>(1)
            editor
        }.`when`(editor).putString(any(), any())
        doAnswer { inv ->
            data[inv.getArgument(0)] = inv.getArgument<Set<String>>(1)
            editor
        }.`when`(editor).putStringSet(any(), any())
        doAnswer { inv ->
            data.remove(inv.getArgument(0))
            editor
        }.`when`(editor).remove(any())
        doAnswer {
            data.clear()
            editor
        }.`when`(editor).clear()
        doAnswer { }.`when`(editor).apply()
        doAnswer { true }.`when`(editor).commit()

        doAnswer { inv -> data.containsKey(inv.getArgument(0)) }.`when`(prefs).contains(any())
        doAnswer { inv -> (data[inv.getArgument(0)] as? Boolean) ?: inv.getArgument<Boolean>(1) }.`when`(prefs).getBoolean(any(), any())
        doAnswer { inv -> (data[inv.getArgument(0)] as? Int) ?: inv.getArgument<Int>(1) }.`when`(prefs).getInt(any(), any())
        doAnswer { inv -> (data[inv.getArgument(0)] as? Long) ?: inv.getArgument<Long>(1) }.`when`(prefs).getLong(any(), any())
        doAnswer { inv -> (data[inv.getArgument(0)] as? String) ?: inv.getArgument<String>(1) }.`when`(prefs).getString(any(), any())
        doAnswer { inv ->
            @Suppress("UNCHECKED_CAST")
            (data[inv.getArgument(0)] as? Set<String>) ?: inv.getArgument<Set<String>>(1)
        }.`when`(prefs).getStringSet(any(), any())
        doAnswer { editor }.`when`(prefs).edit()
        return prefs
    }

    private fun createPrefsRepo(prefs: SharedPreferences): PrefsRepoImpl {
        val config = Configuration().apply { smallestScreenWidthDp = 400 }
        val resources = mock<Resources> {
            on { configuration }.thenReturn(config)
        }
        val context = mock<Context> {
            on { this.resources }.thenReturn(resources)
        }
        return PrefsRepoImpl(prefs = prefs, context = context)
    }

    @Test
    fun `exportAppSettings translates ID prefs, preserves fork prefs, and excludes manual orders`() {
        val srcPrefs = createPrefsRepo(inMemoryPrefs()).apply {
            vacationMode = true
            vacationPeriods = "2026-12-20..2026-12-22"
            timetablePrepLead = 600_000L
            showUniTab = false
            darkMode = 2
            cardOrder = 2 // MANUAL mode enum value
            cardOrderManual = setOf("1", "2")
            recordTypesFilteredOnList = setOf("10")
            categoriesFilteredOnChart = setOf("20")
            tagsFilteredOnList = setOf("30")
            autostartPomodoroActivities = setOf("10")
            studyBtAudioAttenuationEnabled = false
            studyAudioGainDb = -15
            studyAudioFadeDurationSec = 5
            studyAudioBluetoothOnly = false
        }

        val srcLookup = FakeLookup(
            mapOf(
                ("activity" to 10L) to "uuid-act-10",
                ("category" to 20L) to "uuid-cat-20",
                ("record_tag" to 30L) to "uuid-tag-30",
            ),
        )
        val srcMapper = createMapper(BackupPrefsRepo(srcPrefs))
        val exported = srcMapper.exportAppSettings(srcLookup)

        @Suppress("UNCHECKED_CAST")
        val exportedPrefs = exported["prefs"] as Map<String, Any?>
        assertFalse(exportedPrefs.containsKey(PrefsRepoImpl.KEY_CARD_ORDER_MANUAL))
        assertFalse(exportedPrefs.containsKey(PrefsRepoImpl.KEY_CATEGORY_ORDER_MANUAL))
        assertFalse(exportedPrefs.containsKey(PrefsRepoImpl.KEY_TAG_ORDER_MANUAL))
        assertEquals(true, exportedPrefs[PrefsRepoImpl.KEY_VACATION_MODE])
        assertEquals("2026-12-20..2026-12-22", exportedPrefs[PrefsRepoImpl.KEY_VACATION_PERIODS])
        assertEquals(listOf("uuid-act-10"), exportedPrefs[PrefsRepoImpl.KEY_RECORD_TYPES_FILTERED_ON_LIST])
        assertEquals(listOf("uuid-cat-20"), exportedPrefs[PrefsRepoImpl.KEY_CATEGORIES_TYPES_FILTERED_ON_CHART])
        assertEquals(listOf("uuid-tag-30"), exportedPrefs[PrefsRepoImpl.KEY_TAGS_FILTERED_ON_LIST])

        // Simulate fresh device where local Room IDs are completely different (999, 888, 777)
        val dstPrefs = createPrefsRepo(inMemoryPrefs())
        val dstLookup = FakeLookup(
            mapOf(
                ("activity" to 999L) to "uuid-act-10",
                ("category" to 888L) to "uuid-cat-20",
                ("record_tag" to 777L) to "uuid-tag-30",
            ),
        )
        val dstMapper = createMapper(BackupPrefsRepo(dstPrefs))

        // Simulate Moshi JSON round-trip (integers come back as Doubles)
        val jsonRoundTripped = mapOf(
            "id" to "default",
            "prefs" to exportedPrefs.mapValues { (_, v) ->
                when (v) {
                    is Int -> v.toDouble()
                    is Long -> v.toDouble()
                    else -> v
                }
            },
        )
        dstMapper.importAppSettings(jsonRoundTripped, dstLookup)

        assertTrue(dstPrefs.vacationMode)
        assertEquals("2026-12-20..2026-12-22", dstPrefs.vacationPeriods)
        assertEquals(600_000L, dstPrefs.timetablePrepLead)
        assertFalse(dstPrefs.showUniTab)
        assertEquals(2, dstPrefs.darkMode)
        assertEquals(2, dstPrefs.cardOrder)
        assertEquals(setOf("999"), dstPrefs.recordTypesFilteredOnList)
        assertEquals(setOf("888"), dstPrefs.categoriesFilteredOnChart)
        assertEquals(setOf("777"), dstPrefs.tagsFilteredOnList)
        assertEquals(setOf("999"), dstPrefs.autostartPomodoroActivities)
        assertFalse(dstPrefs.studyBtAudioAttenuationEnabled)
        assertEquals(-15, dstPrefs.studyAudioGainDb)
        assertEquals(5, dstPrefs.studyAudioFadeDurationSec)
        assertFalse(dstPrefs.studyAudioBluetoothOnly)
    }

    @Test
    fun `exportAppConfigExtras and importAppConfigExtras round-trip goals, rules, reminders, favourites`() = runTest {
        val types = mutableListOf(
            RecordType(
                id = 1L,
                name = "Lernen",
                icon = "ic_school",
                color = AppColor(colorId = 1, colorInt = ""),
                defaultDuration = 1800L,
                note = "Pomodoro note",
            ),
        )
        val goals = mutableListOf(
            RecordTypeGoal(
                id = 5L,
                idData = RecordTypeGoal.IdData.Type(1L),
                range = RecordTypeGoal.Range.Daily,
                type = RecordTypeGoal.Type.Duration(3600L),
                subtype = RecordTypeGoal.Subtype.Goal,
                daysOfWeek = setOf(DayOfWeek.MONDAY, DayOfWeek.WEDNESDAY),
            ),
        )
        val reminders = mutableListOf(
            ScheduledReminder(
                id = 7L,
                enabled = true,
                text = "Start Lernen",
                schedule = ScheduledReminder.Schedule.ActivityEvent(
                    event = RecordTimerEvent.STOPPED,
                    target = ScheduledReminder.Condition.Target.Activity(1L),
                ),
                condition = ScheduledReminder.Condition.RecordsNotTrackedToday(
                    target = ScheduledReminder.Condition.Target.Tag(3L),
                ),
            ),
        )
        val overrides = mutableListOf(
            ActivityReminderOverride(
                activityId = 1L,
                mode = ActivityReminderOverride.Mode.Custom(
                    ActivityReminderOverride.Rule(
                        id = 1L,
                        durationSeconds = 900L,
                        recurrent = true,
                        applicableDaysOfWeek = setOf(DayOfWeek.FRIDAY),
                        doNotDisturbStartMillis = 0L,
                        doNotDisturbEndMillis = 1000L,
                    ),
                ),
            ),
        )
        val rules = mutableListOf(
            ComplexRule(
                id = 9L,
                disabled = false,
                action = ComplexRule.Action.AssignTag,
                actionDisallowOnlyPrevious = false,
                actionAssignTagValues = listOf(RecordBase.Tag(tagId = 3L, numericValue = 2.5)),
                actionAssignTagValueOnStartIds = setOf(3L),
                conditionStartingTypeIds = setOf(1L),
                conditionCurrentTypeIds = emptySet(),
                conditionDaysOfWeek = setOf(DayOfWeek.TUESDAY),
            ),
        )
        val filters = mutableListOf(
            ActivityFilter(
                id = 11L,
                selectedIds = setOf(2L),
                type = ActivityFilter.Type.Category,
                name = "Uni",
                color = AppColor(colorId = 4, colorInt = "#123456"),
                selected = true,
            ),
        )
        val suggestions = mutableListOf(
            ActivitySuggestion(id = 12L, forTypeId = 1L, suggestionIds = setOf(1L)),
        )
        val shortcuts = mutableListOf(
            RecordShortcut(
                id = 13L,
                target = RecordShortcut.Target.Record(
                    typeId = 1L,
                    comment = "Fast",
                    tags = listOf(RecordBase.Tag(tagId = 3L, numericValue = 1.0)),
                ),
            ),
        )
        val favColors = mutableListOf(FavouriteColor(id = 1L, colorInt = "#abcdef"))
        val favIcons = mutableListOf(FavouriteIcon(id = 1L, icon = "ic_star"))
        val favComments = mutableListOf(FavouriteComment(id = 4L, comment = "Review"))
        val typeToFavComments = mutableListOf(RecordTypeToFavouriteComment(recordTypeId = 1L, commentId = 4L))

        val srcLookup = FakeLookup(
            mapOf(
                ("activity" to 1L) to "act-1",
                ("category" to 2L) to "cat-2",
                ("record_tag" to 3L) to "tag-3",
            ),
        )
        val srcMapper = AppConfigSyncMapper(
            backupPrefsRepo = BackupPrefsRepo(createPrefsRepo(inMemoryPrefs())),
            recordTypeRepo = fakeRecordTypeRepo(types),
            recordTypeGoalRepo = fakeGoalRepo(goals),
            scheduledReminderRepo = fakeReminderRepo(reminders),
            activityReminderOverrideRepo = fakeOverrideRepo(overrides),
            complexRuleRepo = fakeComplexRuleRepo(rules),
            activityFilterRepo = fakeFilterRepo(filters),
            activitySuggestionRepo = fakeSuggestionRepo(suggestions),
            recordShortcutRepo = fakeShortcutRepo(shortcuts),
            recordShortcutToRecordTagRepo = fakeShortcutTagRepo(),
            favouriteColorRepo = fakeFavColorRepo(favColors),
            favouriteIconRepo = fakeFavIconRepo(favIcons),
            favouriteCommentRepo = fakeFavCommentRepo(favComments),
            recordTypeToFavouriteCommentRepo = fakeTypeToFavCommentRepo(typeToFavComments),
        )

        val exported = srcMapper.exportAppConfigExtras(srcLookup)

        val dstTypes = mutableListOf(
            RecordType(
                id = 101L,
                name = "Lernen",
                icon = "ic_school",
                color = AppColor(colorId = 1, colorInt = ""),
                defaultDuration = 0L,
                note = "",
            ),
        )
        val dstGoals = mutableListOf<RecordTypeGoal>()
        val dstReminders = mutableListOf<ScheduledReminder>()
        val dstOverrides = mutableListOf<ActivityReminderOverride>()
        val dstRules = mutableListOf<ComplexRule>()
        val dstFilters = mutableListOf<ActivityFilter>()
        val dstSuggestions = mutableListOf<ActivitySuggestion>()
        val dstShortcuts = mutableListOf<RecordShortcut>()
        val dstShortcutTagLinks = mutableListOf<Pair<Long, List<RecordBase.Tag>>>()
        val dstFavColors = mutableListOf<FavouriteColor>()
        val dstFavIcons = mutableListOf<FavouriteIcon>()
        val dstFavComments = mutableListOf<FavouriteComment>()
        val dstTypeToFavComments = mutableListOf<RecordTypeToFavouriteComment>()

        val dstLookup = FakeLookup(
            mapOf(
                ("activity" to 101L) to "act-1",
                ("category" to 202L) to "cat-2",
                ("record_tag" to 303L) to "tag-3",
            ),
        )
        val dstMapper = AppConfigSyncMapper(
            backupPrefsRepo = BackupPrefsRepo(createPrefsRepo(inMemoryPrefs())),
            recordTypeRepo = fakeRecordTypeRepo(dstTypes),
            recordTypeGoalRepo = fakeGoalRepo(dstGoals),
            scheduledReminderRepo = fakeReminderRepo(dstReminders),
            activityReminderOverrideRepo = fakeOverrideRepo(dstOverrides),
            complexRuleRepo = fakeComplexRuleRepo(dstRules),
            activityFilterRepo = fakeFilterRepo(dstFilters),
            activitySuggestionRepo = fakeSuggestionRepo(dstSuggestions),
            recordShortcutRepo = fakeShortcutRepo(dstShortcuts),
            recordShortcutToRecordTagRepo = mock {
                onBlocking { clear() }.thenAnswer { dstShortcutTagLinks.clear() }
                onBlocking { addRecordTags(any(), any()) }.thenAnswer { inv ->
                    dstShortcutTagLinks.add(inv.getArgument<Long>(0) to inv.getArgument(1))
                }
            },
            favouriteColorRepo = fakeFavColorRepo(dstFavColors),
            favouriteIconRepo = fakeFavIconRepo(dstFavIcons),
            favouriteCommentRepo = fakeFavCommentRepo(dstFavComments),
            recordTypeToFavouriteCommentRepo = fakeTypeToFavCommentRepo(dstTypeToFavComments),
        )

        dstMapper.importAppConfigExtras(exported, dstLookup)

        assertEquals(1800L, dstTypes.single().defaultDuration)
        assertEquals("Pomodoro note", dstTypes.single().note)
        assertEquals(RecordTypeGoal.IdData.Type(101L), dstGoals.single().idData)
        assertEquals(3600L, dstGoals.single().type.value)
        assertEquals(ScheduledReminder.Condition.Target.Activity(101L), (dstReminders.single().schedule as ScheduledReminder.Schedule.ActivityEvent).target)
        assertEquals(101L, dstOverrides.single().activityId)
        assertEquals(setOf(101L), dstRules.single().conditionStartingTypeIds)
        assertEquals(setOf(303L), dstRules.single().actionAssignTagValueOnStartIds)
        assertEquals(setOf(202L), dstFilters.single().selectedIds)
        assertEquals(101L, dstSuggestions.single().forTypeId)
        assertEquals(101L, (dstShortcuts.single().target as RecordShortcut.Target.Record).typeId)
        assertEquals(listOf(RecordBase.Tag(303L, 1.0)), dstShortcutTagLinks.single().second)
        assertEquals("#abcdef", dstFavColors.single().colorInt)
        assertEquals("ic_star", dstFavIcons.single().icon)
        assertEquals("Review", dstFavComments.single().comment)
        assertEquals(101L, dstTypeToFavComments.single().recordTypeId)
    }

    private fun createMapper(backupPrefsRepo: BackupPrefsRepo) = AppConfigSyncMapper(
        backupPrefsRepo = backupPrefsRepo,
        recordTypeRepo = fakeRecordTypeRepo(mutableListOf()),
        recordTypeGoalRepo = fakeGoalRepo(mutableListOf()),
        scheduledReminderRepo = fakeReminderRepo(mutableListOf()),
        activityReminderOverrideRepo = fakeOverrideRepo(mutableListOf()),
        complexRuleRepo = fakeComplexRuleRepo(mutableListOf()),
        activityFilterRepo = fakeFilterRepo(mutableListOf()),
        activitySuggestionRepo = fakeSuggestionRepo(mutableListOf()),
        recordShortcutRepo = fakeShortcutRepo(mutableListOf()),
        recordShortcutToRecordTagRepo = fakeShortcutTagRepo(),
        favouriteColorRepo = fakeFavColorRepo(mutableListOf()),
        favouriteIconRepo = fakeFavIconRepo(mutableListOf()),
        favouriteCommentRepo = fakeFavCommentRepo(mutableListOf()),
        recordTypeToFavouriteCommentRepo = fakeTypeToFavCommentRepo(mutableListOf()),
    )

    private fun fakeRecordTypeRepo(store: MutableList<RecordType>) = mock<RecordTypeRepo> {
        onBlocking { getAll() }.thenAnswer { store.toList() }
        onBlocking { add(any()) }.thenAnswer { inv ->
            val item = inv.getArgument<RecordType>(0)
            store.removeAll { it.id == item.id }
            store.add(item)
            item.id
        }
    }

    private fun fakeGoalRepo(store: MutableList<RecordTypeGoal>) = mock<RecordTypeGoalRepo> {
        onBlocking { getAll() }.thenAnswer { store.toList() }
        onBlocking { clear() }.thenAnswer { store.clear() }
        onBlocking { add(any()) }.thenAnswer { inv ->
            store.add(inv.getArgument(0))
            1L
        }
    }

    private fun fakeReminderRepo(store: MutableList<ScheduledReminder>) = mock<ScheduledReminderRepo> {
        onBlocking { getAll() }.thenAnswer { store.toList() }
        onBlocking { clear() }.thenAnswer { store.clear() }
        onBlocking { add(any()) }.thenAnswer { inv ->
            store.add(inv.getArgument(0))
            1L
        }
    }

    private fun fakeOverrideRepo(store: MutableList<ActivityReminderOverride>) = mock<ActivityReminderOverrideRepo> {
        onBlocking { getAll() }.thenAnswer { store.toList() }
        onBlocking { clear() }.thenAnswer { store.clear() }
        onBlocking { save(any()) }.thenAnswer { inv -> store.add(inv.getArgument(0)) }
    }

    private fun fakeComplexRuleRepo(store: MutableList<ComplexRule>) = mock<ComplexRuleRepo> {
        onBlocking { getAll() }.thenAnswer { store.toList() }
        onBlocking { clear() }.thenAnswer { store.clear() }
        onBlocking { add(any()) }.thenAnswer { inv ->
            store.add(inv.getArgument(0))
            1L
        }
    }

    private fun fakeFilterRepo(store: MutableList<ActivityFilter>) = mock<ActivityFilterRepo> {
        onBlocking { getAll() }.thenAnswer { store.toList() }
        onBlocking { clear() }.thenAnswer { store.clear() }
        onBlocking { add(any()) }.thenAnswer { inv ->
            store.add(inv.getArgument(0))
            1L
        }
    }

    private fun fakeSuggestionRepo(store: MutableList<ActivitySuggestion>) = mock<ActivitySuggestionRepo> {
        onBlocking { getAll() }.thenAnswer { store.toList() }
        onBlocking { clear() }.thenAnswer { store.clear() }
        onBlocking { add(any()) }.thenAnswer { inv -> store.addAll(inv.getArgument(0)) }
    }

    private fun fakeShortcutRepo(store: MutableList<RecordShortcut>) = mock<RecordShortcutRepo> {
        onBlocking { getAll() }.thenAnswer { store.toList() }
        onBlocking { clear() }.thenAnswer { store.clear() }
        onBlocking { add(any()) }.thenAnswer { inv ->
            val nextId = (store.size + 1).toLong()
            store.add(inv.getArgument<RecordShortcut>(0).copy(id = nextId))
            nextId
        }
    }

    private fun fakeShortcutTagRepo() = mock<RecordShortcutToRecordTagRepo>()

    private fun fakeFavColorRepo(store: MutableList<FavouriteColor>) = mock<FavouriteColorRepo> {
        onBlocking { getAll() }.thenAnswer { store.toList() }
        onBlocking { clear() }.thenAnswer { store.clear() }
        onBlocking { add(any()) }.thenAnswer { inv ->
            store.add(inv.getArgument(0))
            1L
        }
    }

    private fun fakeFavIconRepo(store: MutableList<FavouriteIcon>) = mock<FavouriteIconRepo> {
        onBlocking { getAll() }.thenAnswer { store.toList() }
        onBlocking { clear() }.thenAnswer { store.clear() }
        onBlocking { add(any()) }.thenAnswer { inv ->
            store.add(inv.getArgument(0))
            1L
        }
    }

    private fun fakeFavCommentRepo(store: MutableList<FavouriteComment>) = mock<FavouriteCommentRepo> {
        onBlocking { getAll() }.thenAnswer { store.toList() }
        onBlocking { clear() }.thenAnswer { store.clear() }
        onBlocking { add(any()) }.thenAnswer { inv ->
            val nextId = (store.size + 1).toLong()
            store.add(inv.getArgument<FavouriteComment>(0).copy(id = nextId))
            nextId
        }
    }

    private fun fakeTypeToFavCommentRepo(store: MutableList<RecordTypeToFavouriteComment>) = mock<RecordTypeToFavouriteCommentRepo> {
        onBlocking { getAll() }.thenAnswer { store.toList() }
        onBlocking { clear() }.thenAnswer { store.clear() }
        onBlocking { add(any()) }.thenAnswer { inv -> store.add(inv.getArgument(0)) }
    }
}
