package com.example.util.simpletimetracker.data_sync.engine

import com.example.util.simpletimetracker.data_local.backup.BackupPrefsRepo
import com.example.util.simpletimetracker.data_local.prefs.PrefsRepoImpl.Companion.KEY_AUTOSTART_POMODORO_ACTIVITIES
import com.example.util.simpletimetracker.data_local.prefs.PrefsRepoImpl.Companion.KEY_CATEGORIES_TYPES_FILTERED_ON_CHART
import com.example.util.simpletimetracker.data_local.prefs.PrefsRepoImpl.Companion.KEY_CATEGORIES_TYPES_FILTERED_ON_LIST
import com.example.util.simpletimetracker.data_local.prefs.PrefsRepoImpl.Companion.KEY_CLOSE_AFTER_ONE_TAG_EXCLUDE_ACTIVITIES
import com.example.util.simpletimetracker.data_local.prefs.PrefsRepoImpl.Companion.KEY_RECORD_TYPES_FILTERED_ON_CHART
import com.example.util.simpletimetracker.data_local.prefs.PrefsRepoImpl.Companion.KEY_RECORD_TYPES_FILTERED_ON_LIST
import com.example.util.simpletimetracker.data_local.prefs.PrefsRepoImpl.Companion.KEY_SELECTED_PREDEFINED_FILTERS
import com.example.util.simpletimetracker.data_local.prefs.PrefsRepoImpl.Companion.KEY_SHOW_COMMENT_INPUT_EXCLUDE_ACTIVITIES
import com.example.util.simpletimetracker.data_local.prefs.PrefsRepoImpl.Companion.KEY_SHOW_RECORD_TAG_SELECTION_EXCLUDE_ACTIVITIES
import com.example.util.simpletimetracker.data_local.prefs.PrefsRepoImpl.Companion.KEY_TAGS_FILTERED_ON_CHART
import com.example.util.simpletimetracker.data_local.prefs.PrefsRepoImpl.Companion.KEY_TAGS_FILTERED_ON_LIST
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
import com.example.util.simpletimetracker.domain.recordType.model.RecordTypeGoal
import com.example.util.simpletimetracker.domain.recordType.repo.RecordTypeGoalRepo
import com.example.util.simpletimetracker.domain.recordType.repo.RecordTypeRepo
import com.example.util.simpletimetracker.domain.scheduledReminder.model.ScheduledReminder
import com.example.util.simpletimetracker.domain.scheduledReminder.repo.ScheduledReminderRepo
import java.util.TreeMap
import javax.inject.Inject
import javax.inject.Singleton

/**
 * Provides bidirectional lookup between local Room row IDs and server sync UUIDs.
 */
interface SyncIdLookup {
    fun existingSyncId(entityType: String, localId: Long): String?
    fun localIdOf(entityType: String, syncId: String): Long?
}

/**
 * Serializes and restores ALL syncable SharedPreferences ("app_settings") and
 * auxiliary Room configuration tables ("app_config_extras") with all referenced
 * entity IDs mapped via [SyncIdLookup] and deterministic canonical ordering.
 */
@Singleton
class AppConfigSyncMapper @Inject constructor(
    private val backupPrefsRepo: BackupPrefsRepo,
    private val recordTypeRepo: RecordTypeRepo,
    private val recordTypeGoalRepo: RecordTypeGoalRepo,
    private val scheduledReminderRepo: ScheduledReminderRepo,
    private val activityReminderOverrideRepo: ActivityReminderOverrideRepo,
    private val complexRuleRepo: ComplexRuleRepo,
    private val activityFilterRepo: ActivityFilterRepo,
    private val activitySuggestionRepo: ActivitySuggestionRepo,
    private val recordShortcutRepo: RecordShortcutRepo,
    private val recordShortcutToRecordTagRepo: RecordShortcutToRecordTagRepo,
    private val favouriteColorRepo: FavouriteColorRepo,
    private val favouriteIconRepo: FavouriteIconRepo,
    private val favouriteCommentRepo: FavouriteCommentRepo,
    private val recordTypeToFavouriteCommentRepo: RecordTypeToFavouriteCommentRepo,
) {

    fun exportAppSettings(lookup: SyncIdLookup): Map<String, Any?> {
        val rawPrefs = backupPrefsRepo.exportSyncablePrefsMap()
        val translatedPrefs = TreeMap<String, Any?>()
        rawPrefs.forEach { (key, value) ->
            val entityType = ID_PREF_ENTITY_TYPES[key]
            translatedPrefs[key] = if (entityType != null && value is Collection<*>) {
                value.mapNotNull { (it as? String)?.toLongOrNull() }
                    .mapNotNull { lookup.existingSyncId(entityType, it) }
                    .sorted()
            } else {
                value
            }
        }
        return TreeMap<String, Any?>().apply {
            put("id", SINGLETON_ID)
            put("prefs", translatedPrefs)
        }
    }

    fun importAppSettings(data: Map<String, Any?>, lookup: SyncIdLookup) {
        val rawPrefs = data["prefs"] as? Map<*, *> ?: return
        val translated = mutableMapOf<String, Any?>()
        rawPrefs.forEach { (k, value) ->
            val key = k as? String ?: return@forEach
            val entityType = ID_PREF_ENTITY_TYPES[key]
            if (entityType != null && value is Collection<*>) {
                translated[key] = value.mapNotNull { it as? String }
                    .mapNotNull { lookup.localIdOf(entityType, it)?.toString() }
            } else {
                translated[key] = value
            }
        }
        backupPrefsRepo.importSyncablePrefsMap(translated)
    }

    suspend fun exportAppConfigExtras(lookup: SyncIdLookup): Map<String, Any?> {
        val activityExtras = TreeMap<String, Any?>()
        recordTypeRepo.getAll().forEach { type ->
            if (type.defaultDuration != 0L || type.note.isNotEmpty()) {
                val syncId = lookup.existingSyncId(ENTITY_ACTIVITY, type.id) ?: return@forEach
                activityExtras[syncId] = TreeMap<String, Any?>().apply {
                    put("default_duration", type.defaultDuration)
                    put("note", type.note)
                }
            }
        }

        val goals = recordTypeGoalRepo.getAll()
            .mapNotNull { exportGoal(it, lookup) }
            .sortedBy { canonicalSortKey(it) }

        val scheduledReminders = scheduledReminderRepo.getAll()
            .mapNotNull { exportScheduledReminder(it, lookup) }
            .sortedBy { canonicalSortKey(it) }

        val activityReminderOverrides = activityReminderOverrideRepo.getAll()
            .mapNotNull { exportActivityReminderOverride(it, lookup) }
            .sortedBy { canonicalSortKey(it) }

        val complexRules = complexRuleRepo.getAll()
            .map { exportComplexRule(it, lookup) }
            .sortedBy { canonicalSortKey(it) }

        val activityFilters = activityFilterRepo.getAll()
            .map { exportActivityFilter(it, lookup) }
            .sortedBy { canonicalSortKey(it) }

        val activitySuggestions = activitySuggestionRepo.getAll()
            .mapNotNull { exportActivitySuggestion(it, lookup) }
            .sortedBy { canonicalSortKey(it) }

        val recordShortcuts = recordShortcutRepo.getAll()
            .mapNotNull { exportRecordShortcut(it, lookup) }
            .sortedBy { canonicalSortKey(it) }

        val favouriteColors = favouriteColorRepo.getAll()
            .map { it.colorInt }
            .distinct()
            .sorted()

        val favouriteIcons = favouriteIconRepo.getAll()
            .map { it.icon }
            .distinct()
            .sorted()

        val commentsById = favouriteCommentRepo.getAll().associateBy { it.id }
        val favouriteComments = commentsById.values
            .map { it.comment }
            .distinct()
            .sorted()

        val typeToFavouriteComments = TreeMap<String, List<String>>()
        recordTypeToFavouriteCommentRepo.getAll()
            .groupBy { it.recordTypeId }
            .forEach { (typeId, links) ->
                val activitySyncId = lookup.existingSyncId(ENTITY_ACTIVITY, typeId) ?: return@forEach
                val comments = links.mapNotNull { commentsById[it.commentId]?.comment }
                    .distinct()
                    .sorted()
                if (comments.isNotEmpty()) {
                    typeToFavouriteComments[activitySyncId] = comments
                }
            }

        return TreeMap<String, Any?>().apply {
            put("id", SINGLETON_ID)
            put("activity_extras", activityExtras)
            put("record_type_goals", goals)
            put("scheduled_reminders", scheduledReminders)
            put("activity_reminder_overrides", activityReminderOverrides)
            put("complex_rules", complexRules)
            put("activity_filters", activityFilters)
            put("activity_suggestions", activitySuggestions)
            put("record_shortcuts", recordShortcuts)
            put("favourite_colors", favouriteColors)
            put("favourite_icons", favouriteIcons)
            put("favourite_comments", favouriteComments)
            put("type_to_favourite_comments", typeToFavouriteComments)
        }
    }

    suspend fun importAppConfigExtras(data: Map<String, Any?>, lookup: SyncIdLookup) {
        (data["activity_extras"] as? Map<*, *>)?.let { extrasMap ->
            val typesById = recordTypeRepo.getAll().associateBy { it.id }
            extrasMap.forEach { (k, v) ->
                val syncId = k as? String ?: return@forEach
                val payload = v as? Map<*, *> ?: return@forEach
                val localId = lookup.localIdOf(ENTITY_ACTIVITY, syncId) ?: return@forEach
                val existing = typesById[localId] ?: return@forEach
                val defaultDuration = (payload["default_duration"] as? Number)?.toLong() ?: existing.defaultDuration
                val note = payload["note"] as? String ?: existing.note
                if (defaultDuration != existing.defaultDuration || note != existing.note) {
                    recordTypeRepo.add(existing.copy(defaultDuration = defaultDuration, note = note))
                }
            }
        }

        (data["record_type_goals"] as? List<*>)?.let { list ->
            recordTypeGoalRepo.clear()
            list.forEach { item ->
                (item as? Map<*, *>)?.let { parseGoal(it, lookup) }?.let { recordTypeGoalRepo.add(it) }
            }
        }

        (data["scheduled_reminders"] as? List<*>)?.let { list ->
            scheduledReminderRepo.clear()
            list.forEach { item ->
                (item as? Map<*, *>)?.let { parseScheduledReminder(it, lookup) }
                    ?.let { scheduledReminderRepo.add(it) }
            }
        }

        (data["activity_reminder_overrides"] as? List<*>)?.let { list ->
            activityReminderOverrideRepo.clear()
            list.forEach { item ->
                (item as? Map<*, *>)?.let { parseActivityReminderOverride(it, lookup) }
                    ?.let { activityReminderOverrideRepo.save(it) }
            }
        }

        (data["complex_rules"] as? List<*>)?.let { list ->
            complexRuleRepo.clear()
            list.forEach { item ->
                (item as? Map<*, *>)?.let { parseComplexRule(it, lookup) }
                    ?.let { complexRuleRepo.add(it) }
            }
        }

        (data["activity_filters"] as? List<*>)?.let { list ->
            activityFilterRepo.clear()
            list.forEach { item ->
                (item as? Map<*, *>)?.let { parseActivityFilter(it, lookup) }
                    ?.let { activityFilterRepo.add(it) }
            }
        }

        (data["activity_suggestions"] as? List<*>)?.let { list ->
            activitySuggestionRepo.clear()
            val parsed = list.mapNotNull { item ->
                (item as? Map<*, *>)?.let { parseActivitySuggestion(it, lookup) }
            }
            if (parsed.isNotEmpty()) {
                activitySuggestionRepo.add(parsed)
            }
        }

        (data["record_shortcuts"] as? List<*>)?.let { list ->
            recordShortcutToRecordTagRepo.clear()
            recordShortcutRepo.clear()
            list.forEach { item ->
                val shortcut = (item as? Map<*, *>)?.let { parseRecordShortcut(it, lookup) }
                    ?: return@forEach
                val newId = recordShortcutRepo.add(shortcut)
                val recordTarget = shortcut.target as? RecordShortcut.Target.Record
                if (recordTarget != null && recordTarget.tags.isNotEmpty()) {
                    recordShortcutToRecordTagRepo.addRecordTags(newId, recordTarget.tags)
                }
            }
        }

        (data["favourite_colors"] as? List<*>)?.let { list ->
            favouriteColorRepo.clear()
            list.mapNotNull { it as? String }
                .filter { it.isNotEmpty() }
                .forEach { favouriteColorRepo.add(FavouriteColor(colorInt = it)) }
        }

        (data["favourite_icons"] as? List<*>)?.let { list ->
            favouriteIconRepo.clear()
            list.mapNotNull { it as? String }
                .filter { it.isNotEmpty() }
                .forEach { favouriteIconRepo.add(FavouriteIcon(icon = it)) }
        }

        val hasComments = data.containsKey("favourite_comments")
        val hasCommentLinks = data.containsKey("type_to_favourite_comments")
        if (hasComments || hasCommentLinks) {
            if (hasCommentLinks) {
                recordTypeToFavouriteCommentRepo.clear()
            }
            val commentTextToLocalId = mutableMapOf<String, Long>()
            if (hasComments) {
                favouriteCommentRepo.clear()
                (data["favourite_comments"] as? List<*>)
                    ?.mapNotNull { it as? String }
                    ?.filter { it.isNotEmpty() }
                    ?.forEach { commentText ->
                        val insertedId = favouriteCommentRepo.add(FavouriteComment(comment = commentText))
                        commentTextToLocalId[commentText] = insertedId
                    }
            } else {
                favouriteCommentRepo.getAll().forEach {
                    commentTextToLocalId[it.comment] = it.id
                }
            }
            if (hasCommentLinks) {
                (data["type_to_favourite_comments"] as? Map<*, *>)?.forEach { (actKey, rawComments) ->
                    val actSyncId = actKey as? String ?: return@forEach
                    val typeLocalId = lookup.localIdOf(ENTITY_ACTIVITY, actSyncId) ?: return@forEach
                    val comments = (rawComments as? List<*>)?.mapNotNull { it as? String }.orEmpty()
                    comments.forEach { commentText ->
                        val commentId = commentTextToLocalId[commentText]
                            ?: favouriteCommentRepo.add(FavouriteComment(comment = commentText)).also {
                                commentTextToLocalId[commentText] = it
                            }
                        recordTypeToFavouriteCommentRepo.add(
                            RecordTypeToFavouriteComment(
                                recordTypeId = typeLocalId,
                                commentId = commentId,
                            ),
                        )
                    }
                }
            }
        }
    }

    private fun exportGoal(goal: RecordTypeGoal, lookup: SyncIdLookup): TreeMap<String, Any?>? {
        val (ownerType, ownerSyncId) = when (val idData = goal.idData) {
            is RecordTypeGoal.IdData.Type -> "type" to lookup.existingSyncId(ENTITY_ACTIVITY, idData.value)
            is RecordTypeGoal.IdData.Category -> "category" to lookup.existingSyncId(ENTITY_CATEGORY, idData.value)
            is RecordTypeGoal.IdData.Tag -> "tag" to lookup.existingSyncId(ENTITY_RECORD_TAG, idData.value)
        }
        val resolvedSyncId = ownerSyncId ?: return null
        val range = when (goal.range) {
            is RecordTypeGoal.Range.Session -> "session"
            is RecordTypeGoal.Range.Daily -> "daily"
            is RecordTypeGoal.Range.Weekly -> "weekly"
            is RecordTypeGoal.Range.Monthly -> "monthly"
            is RecordTypeGoal.Range.Yearly -> "yearly"
        }
        val type = when (goal.type) {
            is RecordTypeGoal.Type.Duration -> "duration"
            is RecordTypeGoal.Type.Count -> "count"
        }
        val subtype = when (goal.subtype) {
            is RecordTypeGoal.Subtype.Goal -> "goal"
            is RecordTypeGoal.Subtype.Limit -> "limit"
        }
        return TreeMap<String, Any?>().apply {
            put("days_of_week", goal.daysOfWeek.map { it.name }.sorted())
            put("owner_sync_id", resolvedSyncId)
            put("owner_type", ownerType)
            put("range", range)
            put("subtype", subtype)
            put("type", type)
            put("value", goal.type.value)
        }
    }

    private fun parseGoal(map: Map<*, *>, lookup: SyncIdLookup): RecordTypeGoal? {
        val ownerType = map["owner_type"] as? String ?: return null
        val ownerSyncId = map["owner_sync_id"] as? String ?: return null
        val entityType = when (ownerType) {
            "type" -> ENTITY_ACTIVITY
            "category" -> ENTITY_CATEGORY
            "tag" -> ENTITY_RECORD_TAG
            else -> return null
        }
        val localOwnerId = lookup.localIdOf(entityType, ownerSyncId) ?: return null
        val idData = when (ownerType) {
            "type" -> RecordTypeGoal.IdData.Type(localOwnerId)
            "category" -> RecordTypeGoal.IdData.Category(localOwnerId)
            "tag" -> RecordTypeGoal.IdData.Tag(localOwnerId)
            else -> return null
        }
        val range = when (map["range"] as? String) {
            "session" -> RecordTypeGoal.Range.Session
            "daily" -> RecordTypeGoal.Range.Daily
            "weekly" -> RecordTypeGoal.Range.Weekly
            "monthly" -> RecordTypeGoal.Range.Monthly
            "yearly" -> RecordTypeGoal.Range.Yearly
            else -> RecordTypeGoal.Range.Session
        }
        val value = (map["value"] as? Number)?.toLong() ?: 0L
        val type = when (map["type"] as? String) {
            "count" -> RecordTypeGoal.Type.Count(value)
            else -> RecordTypeGoal.Type.Duration(value)
        }
        val subtype = when (map["subtype"] as? String) {
            "limit" -> RecordTypeGoal.Subtype.Limit
            else -> RecordTypeGoal.Subtype.Goal
        }
        val daysOfWeek = parseDaysOfWeek(map["days_of_week"])
        return RecordTypeGoal(
            idData = idData,
            range = range,
            type = type,
            subtype = subtype,
            daysOfWeek = daysOfWeek,
        )
    }

    private fun exportTarget(
        target: ScheduledReminder.Condition.Target,
        lookup: SyncIdLookup,
    ): TreeMap<String, Any?>? {
        val (targetType, targetSyncId) = when (target) {
            is ScheduledReminder.Condition.Target.Activity ->
                "activity" to lookup.existingSyncId(ENTITY_ACTIVITY, target.id)
            is ScheduledReminder.Condition.Target.Category ->
                "category" to lookup.existingSyncId(ENTITY_CATEGORY, target.id)
            is ScheduledReminder.Condition.Target.Tag ->
                "tag" to lookup.existingSyncId(ENTITY_RECORD_TAG, target.id)
        }
        val resolvedSyncId = targetSyncId ?: return null
        return TreeMap<String, Any?>().apply {
            put("sync_id", resolvedSyncId)
            put("type", targetType)
        }
    }

    private fun parseTarget(map: Map<*, *>?, lookup: SyncIdLookup): ScheduledReminder.Condition.Target? {
        map ?: return null
        val type = map["type"] as? String ?: return null
        val syncId = map["sync_id"] as? String ?: return null
        val entityType = when (type) {
            "activity" -> ENTITY_ACTIVITY
            "category" -> ENTITY_CATEGORY
            "tag" -> ENTITY_RECORD_TAG
            else -> return null
        }
        val localId = lookup.localIdOf(entityType, syncId) ?: return null
        return when (type) {
            "activity" -> ScheduledReminder.Condition.Target.Activity(localId)
            "category" -> ScheduledReminder.Condition.Target.Category(localId)
            "tag" -> ScheduledReminder.Condition.Target.Tag(localId)
            else -> null
        }
    }

    private fun exportScheduledReminder(
        reminder: ScheduledReminder,
        lookup: SyncIdLookup,
    ): TreeMap<String, Any?>? {
        val scheduleMap = TreeMap<String, Any?>()
        when (val s = reminder.schedule) {
            is ScheduledReminder.Schedule.Weekly -> {
                scheduleMap["kind"] = "weekly"
                scheduleMap["days_of_week"] = s.daysOfWeek.map { it.name }.sorted()
                scheduleMap["time_of_day_millis"] = s.timeOfDayMillis
            }
            is ScheduledReminder.Schedule.OneTime -> {
                scheduleMap["kind"] = "one_time"
                scheduleMap["one_time_date"] = s.oneTimeDate
                scheduleMap["time_of_day_millis"] = s.timeOfDayMillis
            }
            is ScheduledReminder.Schedule.Monthly -> {
                scheduleMap["kind"] = "monthly"
                scheduleMap["day_of_month"] = s.dayOfMonth
                scheduleMap["time_of_day_millis"] = s.timeOfDayMillis
            }
            is ScheduledReminder.Schedule.Hourly -> {
                scheduleMap["kind"] = "hourly"
                scheduleMap["interval_seconds"] = s.intervalSeconds
                scheduleMap["start_date"] = s.startDate
                scheduleMap["days_of_week"] = s.daysOfWeek.map { it.name }.sorted()
                scheduleMap["dnd_start_millis"] = s.doNotDisturbStartMillis
                scheduleMap["dnd_end_millis"] = s.doNotDisturbEndMillis
                scheduleMap["time_of_day_millis"] = s.timeOfDayMillis
            }
            is ScheduledReminder.Schedule.ActivityEvent -> {
                val targetMap = exportTarget(s.target, lookup) ?: return null
                scheduleMap["kind"] = "activity_event"
                scheduleMap["event"] = s.event.name
                scheduleMap["target"] = targetMap
            }
        }

        val conditionMap = TreeMap<String, Any?>()
        when (val c = reminder.condition) {
            is ScheduledReminder.Condition.Always -> {
                conditionMap["kind"] = "always"
            }
            is ScheduledReminder.Condition.RecordsNotTrackedToday -> {
                val targetMap = exportTarget(c.target, lookup) ?: return null
                conditionMap["kind"] = "records_not_tracked_today"
                conditionMap["target"] = targetMap
            }
        }

        return TreeMap<String, Any?>().apply {
            put("condition", conditionMap)
            put("enabled", reminder.enabled)
            put("schedule", scheduleMap)
            put("text", reminder.text)
        }
    }

    private fun parseScheduledReminder(
        map: Map<*, *>,
        lookup: SyncIdLookup,
    ): ScheduledReminder? {
        val scheduleMap = map["schedule"] as? Map<*, *> ?: return null
        val conditionMap = map["condition"] as? Map<*, *> ?: return null
        val schedule = when (scheduleMap["kind"] as? String) {
            "weekly" -> ScheduledReminder.Schedule.Weekly(
                daysOfWeek = parseDaysOfWeek(scheduleMap["days_of_week"]),
                timeOfDayMillis = (scheduleMap["time_of_day_millis"] as? Number)?.toLong() ?: 0L,
            )
            "one_time" -> ScheduledReminder.Schedule.OneTime(
                oneTimeDate = (scheduleMap["one_time_date"] as? Number)?.toLong() ?: 0L,
                timeOfDayMillis = (scheduleMap["time_of_day_millis"] as? Number)?.toLong() ?: 0L,
            )
            "monthly" -> ScheduledReminder.Schedule.Monthly(
                dayOfMonth = (scheduleMap["day_of_month"] as? Number)?.toInt() ?: 1,
                timeOfDayMillis = (scheduleMap["time_of_day_millis"] as? Number)?.toLong() ?: 0L,
            )
            "hourly" -> ScheduledReminder.Schedule.Hourly(
                intervalSeconds = (scheduleMap["interval_seconds"] as? Number)?.toLong() ?: 3600L,
                startDate = (scheduleMap["start_date"] as? Number)?.toLong() ?: 0L,
                daysOfWeek = parseDaysOfWeek(scheduleMap["days_of_week"]),
                doNotDisturbStartMillis = (scheduleMap["dnd_start_millis"] as? Number)?.toLong() ?: 0L,
                doNotDisturbEndMillis = (scheduleMap["dnd_end_millis"] as? Number)?.toLong() ?: 0L,
                timeOfDayMillis = (scheduleMap["time_of_day_millis"] as? Number)?.toLong() ?: 0L,
            )
            "activity_event" -> {
                val target = parseTarget(scheduleMap["target"] as? Map<*, *>, lookup) ?: return null
                val event = (scheduleMap["event"] as? String)
                    ?.let { name -> RecordTimerEvent.entries.firstOrNull { it.name == name } }
                    ?: RecordTimerEvent.STARTED
                ScheduledReminder.Schedule.ActivityEvent(
                    event = event,
                    target = target,
                )
            }
            else -> return null
        }

        val condition = when (conditionMap["kind"] as? String) {
            "records_not_tracked_today" -> {
                val target = parseTarget(conditionMap["target"] as? Map<*, *>, lookup) ?: return null
                ScheduledReminder.Condition.RecordsNotTrackedToday(target = target)
            }
            else -> ScheduledReminder.Condition.Always
        }

        return ScheduledReminder(
            enabled = map["enabled"] as? Boolean ?: true,
            text = map["text"] as? String ?: "",
            schedule = schedule,
            condition = condition,
        )
    }

    private fun exportActivityReminderOverride(
        data: ActivityReminderOverride,
        lookup: SyncIdLookup,
    ): TreeMap<String, Any?>? {
        val activitySyncId = lookup.existingSyncId(ENTITY_ACTIVITY, data.activityId) ?: return null
        return TreeMap<String, Any?>().apply {
            put("activity_sync_id", activitySyncId)
            when (val mode = data.mode) {
                is ActivityReminderOverride.Mode.Disabled -> put("mode", "disabled")
                is ActivityReminderOverride.Mode.Custom -> {
                    put("mode", "custom")
                    put("applicable_days_of_week", mode.rule.applicableDaysOfWeek.map { it.name }.sorted())
                    put("dnd_end_millis", mode.rule.doNotDisturbEndMillis)
                    put("dnd_start_millis", mode.rule.doNotDisturbStartMillis)
                    put("duration_seconds", mode.rule.durationSeconds)
                    put("recurrent", mode.rule.recurrent)
                }
            }
        }
    }

    private fun parseActivityReminderOverride(
        map: Map<*, *>,
        lookup: SyncIdLookup,
    ): ActivityReminderOverride? {
        val activitySyncId = map["activity_sync_id"] as? String ?: return null
        val activityLocalId = lookup.localIdOf(ENTITY_ACTIVITY, activitySyncId) ?: return null
        val mode = when (map["mode"] as? String) {
            "custom" -> ActivityReminderOverride.Mode.Custom(
                rule = ActivityReminderOverride.Rule(
                    id = 0L,
                    durationSeconds = (map["duration_seconds"] as? Number)?.toLong() ?: 0L,
                    recurrent = map["recurrent"] as? Boolean ?: false,
                    applicableDaysOfWeek = parseDaysOfWeek(map["applicable_days_of_week"]),
                    doNotDisturbStartMillis = (map["dnd_start_millis"] as? Number)?.toLong() ?: 0L,
                    doNotDisturbEndMillis = (map["dnd_end_millis"] as? Number)?.toLong() ?: 0L,
                ),
            )
            else -> ActivityReminderOverride.Mode.Disabled
        }
        return ActivityReminderOverride(
            activityId = activityLocalId,
            mode = mode,
        )
    }

    private fun exportComplexRule(rule: ComplexRule, lookup: SyncIdLookup): TreeMap<String, Any?> {
        val actionName = when (rule.action) {
            is ComplexRule.Action.AllowMultitasking -> "allow_multitasking"
            is ComplexRule.Action.DisallowMultitasking -> "disallow_multitasking"
            is ComplexRule.Action.AssignTag -> "assign_tag"
        }
        val tagValues = rule.actionAssignTagValues.mapNotNull { tag ->
            val tagSyncId = lookup.existingSyncId(ENTITY_RECORD_TAG, tag.tagId) ?: return@mapNotNull null
            TreeMap<String, Any?>().apply {
                put("numeric_value", tag.numericValue)
                put("tag_sync_id", tagSyncId)
            }
        }.sortedBy { it["tag_sync_id"] as? String ?: "" }
        val tagValueOnStartSyncIds = rule.actionAssignTagValueOnStartIds
            .mapNotNull { lookup.existingSyncId(ENTITY_RECORD_TAG, it) }
            .sorted()
        val startingTypeSyncIds = rule.conditionStartingTypeIds
            .mapNotNull { lookup.existingSyncId(ENTITY_ACTIVITY, it) }
            .sorted()
        val currentTypeSyncIds = rule.conditionCurrentTypeIds
            .mapNotNull { lookup.existingSyncId(ENTITY_ACTIVITY, it) }
            .sorted()
        return TreeMap<String, Any?>().apply {
            put("action", actionName)
            put("action_assign_tag_value_on_start_sync_ids", tagValueOnStartSyncIds)
            put("action_assign_tag_values", tagValues)
            put("action_disallow_only_previous", rule.actionDisallowOnlyPrevious)
            put("condition_current_type_sync_ids", currentTypeSyncIds)
            put("condition_days_of_week", rule.conditionDaysOfWeek.map { it.name }.sorted())
            put("condition_starting_type_sync_ids", startingTypeSyncIds)
            put("disabled", rule.disabled)
        }
    }

    private fun parseComplexRule(map: Map<*, *>, lookup: SyncIdLookup): ComplexRule? {
        val action = when (map["action"] as? String) {
            "allow_multitasking" -> ComplexRule.Action.AllowMultitasking
            "disallow_multitasking" -> ComplexRule.Action.DisallowMultitasking
            "assign_tag" -> ComplexRule.Action.AssignTag
            else -> return null
        }
        val tagValues = (map["action_assign_tag_values"] as? List<*>).orEmpty().mapNotNull { raw ->
            val entry = raw as? Map<*, *> ?: return@mapNotNull null
            val tagSyncId = entry["tag_sync_id"] as? String ?: return@mapNotNull null
            val localTagId = lookup.localIdOf(ENTITY_RECORD_TAG, tagSyncId) ?: return@mapNotNull null
            val numericValue = (entry["numeric_value"] as? Number)?.toDouble()
            RecordBase.Tag(tagId = localTagId, numericValue = numericValue)
        }
        val onStartIds = (map["action_assign_tag_value_on_start_sync_ids"] as? List<*>).orEmpty()
            .mapNotNull { it as? String }
            .mapNotNull { lookup.localIdOf(ENTITY_RECORD_TAG, it) }
            .toSet()
        val startingTypeIds = (map["condition_starting_type_sync_ids"] as? List<*>).orEmpty()
            .mapNotNull { it as? String }
            .mapNotNull { lookup.localIdOf(ENTITY_ACTIVITY, it) }
            .toSet()
        val currentTypeIds = (map["condition_current_type_sync_ids"] as? List<*>).orEmpty()
            .mapNotNull { it as? String }
            .mapNotNull { lookup.localIdOf(ENTITY_ACTIVITY, it) }
            .toSet()
        return ComplexRule(
            disabled = map["disabled"] as? Boolean ?: false,
            action = action,
            actionDisallowOnlyPrevious = map["action_disallow_only_previous"] as? Boolean ?: false,
            actionAssignTagValues = tagValues,
            actionAssignTagValueOnStartIds = onStartIds,
            conditionStartingTypeIds = startingTypeIds,
            conditionCurrentTypeIds = currentTypeIds,
            conditionDaysOfWeek = parseDaysOfWeek(map["condition_days_of_week"]),
        )
    }

    private fun exportActivityFilter(
        filter: ActivityFilter,
        lookup: SyncIdLookup,
    ): TreeMap<String, Any?> {
        val (typeName, entityType) = when (filter.type) {
            is ActivityFilter.Type.Activity -> "activity" to ENTITY_ACTIVITY
            is ActivityFilter.Type.Category -> "category" to ENTITY_CATEGORY
        }
        val selectedSyncIds = filter.selectedIds
            .mapNotNull { lookup.existingSyncId(entityType, it) }
            .sorted()
        return TreeMap<String, Any?>().apply {
            put("color", filter.color.colorInt)
            put("color_id", filter.color.colorId)
            put("name", filter.name)
            put("selected", filter.selected)
            put("selected_sync_ids", selectedSyncIds)
            put("type", typeName)
        }
    }

    private fun parseActivityFilter(map: Map<*, *>, lookup: SyncIdLookup): ActivityFilter? {
        val typeName = map["type"] as? String ?: "activity"
        val (type, entityType) = when (typeName) {
            "category" -> ActivityFilter.Type.Category to ENTITY_CATEGORY
            else -> ActivityFilter.Type.Activity to ENTITY_ACTIVITY
        }
        val selectedIds = (map["selected_sync_ids"] as? List<*>).orEmpty()
            .mapNotNull { it as? String }
            .mapNotNull { lookup.localIdOf(entityType, it) }
            .toSet()
        return ActivityFilter(
            selectedIds = selectedIds,
            type = type,
            name = map["name"] as? String ?: return null,
            color = AppColor(
                colorId = (map["color_id"] as? Number)?.toInt() ?: 0,
                colorInt = map["color"] as? String ?: "",
            ),
            selected = map["selected"] as? Boolean ?: false,
        )
    }

    private fun exportActivitySuggestion(
        suggestion: ActivitySuggestion,
        lookup: SyncIdLookup,
    ): TreeMap<String, Any?>? {
        val forTypeSyncId = lookup.existingSyncId(ENTITY_ACTIVITY, suggestion.forTypeId) ?: return null
        val suggestionSyncIds = suggestion.suggestionIds
            .mapNotNull { lookup.existingSyncId(ENTITY_ACTIVITY, it) }
            .sorted()
        return TreeMap<String, Any?>().apply {
            put("for_type_sync_id", forTypeSyncId)
            put("suggestion_sync_ids", suggestionSyncIds)
        }
    }

    private fun parseActivitySuggestion(
        map: Map<*, *>,
        lookup: SyncIdLookup,
    ): ActivitySuggestion? {
        val forTypeSyncId = map["for_type_sync_id"] as? String ?: return null
        val forTypeId = lookup.localIdOf(ENTITY_ACTIVITY, forTypeSyncId) ?: return null
        val suggestionIds = (map["suggestion_sync_ids"] as? List<*>).orEmpty()
            .mapNotNull { it as? String }
            .mapNotNull { lookup.localIdOf(ENTITY_ACTIVITY, it) }
            .toSet()
        return ActivitySuggestion(
            forTypeId = forTypeId,
            suggestionIds = suggestionIds,
        )
    }

    private fun exportRecordShortcut(
        shortcut: RecordShortcut,
        lookup: SyncIdLookup,
    ): TreeMap<String, Any?>? {
        return when (val target = shortcut.target) {
            is RecordShortcut.Target.Record -> {
                val activitySyncId = lookup.existingSyncId(ENTITY_ACTIVITY, target.typeId) ?: return null
                val tags = target.tags.mapNotNull { tag ->
                    val tagSyncId = lookup.existingSyncId(ENTITY_RECORD_TAG, tag.tagId) ?: return@mapNotNull null
                    TreeMap<String, Any?>().apply {
                        put("numeric_value", tag.numericValue)
                        put("tag_sync_id", tagSyncId)
                    }
                }.sortedBy { it["tag_sync_id"] as? String ?: "" }
                TreeMap<String, Any?>().apply {
                    put("activity_sync_id", activitySyncId)
                    put("comment", target.comment)
                    put("kind", "record")
                    put("tags", tags)
                }
            }
            is RecordShortcut.Target.Setting -> {
                TreeMap<String, Any?>().apply {
                    put("action", target.action.name)
                    put("kind", "setting")
                }
            }
        }
    }

    private fun parseRecordShortcut(
        map: Map<*, *>,
        lookup: SyncIdLookup,
    ): RecordShortcut? {
        return when (map["kind"] as? String) {
            "setting" -> {
                val actionName = map["action"] as? String ?: return null
                val action = RecordShortcut.SettingAction.entries.firstOrNull { it.name == actionName }
                    ?: return null
                RecordShortcut(target = RecordShortcut.Target.Setting(action = action))
            }
            "record" -> {
                val activitySyncId = map["activity_sync_id"] as? String ?: return null
                val typeId = lookup.localIdOf(ENTITY_ACTIVITY, activitySyncId) ?: return null
                val comment = map["comment"] as? String ?: ""
                val tags = (map["tags"] as? List<*>).orEmpty().mapNotNull { raw ->
                    val entry = raw as? Map<*, *> ?: return@mapNotNull null
                    val tagSyncId = entry["tag_sync_id"] as? String ?: return@mapNotNull null
                    val tagId = lookup.localIdOf(ENTITY_RECORD_TAG, tagSyncId) ?: return@mapNotNull null
                    RecordBase.Tag(
                        tagId = tagId,
                        numericValue = (entry["numeric_value"] as? Number)?.toDouble(),
                    )
                }
                RecordShortcut(
                    target = RecordShortcut.Target.Record(
                        typeId = typeId,
                        comment = comment,
                        tags = tags,
                    ),
                )
            }
            else -> null
        }
    }

    private fun parseDaysOfWeek(raw: Any?): Set<DayOfWeek> {
        return (raw as? List<*>).orEmpty()
            .mapNotNull { it as? String }
            .mapNotNull { name -> DayOfWeek.entries.firstOrNull { it.name == name } }
            .toSet()
    }

    private fun canonicalSortKey(map: Map<String, Any?>): String =
        map.entries.sortedBy { it.key }.joinToString("|") { "${it.key}=${it.value}" }

    companion object {
        const val SINGLETON_ID = "default"
        private const val ENTITY_ACTIVITY = "activity"
        private const val ENTITY_CATEGORY = "category"
        private const val ENTITY_RECORD_TAG = "record_tag"

        val ID_PREF_ENTITY_TYPES: Map<String, String> = mapOf(
            KEY_SHOW_RECORD_TAG_SELECTION_EXCLUDE_ACTIVITIES to ENTITY_ACTIVITY,
            KEY_CLOSE_AFTER_ONE_TAG_EXCLUDE_ACTIVITIES to ENTITY_ACTIVITY,
            KEY_SHOW_COMMENT_INPUT_EXCLUDE_ACTIVITIES to ENTITY_ACTIVITY,
            KEY_AUTOSTART_POMODORO_ACTIVITIES to ENTITY_ACTIVITY,
            KEY_RECORD_TYPES_FILTERED_ON_LIST to ENTITY_ACTIVITY,
            KEY_RECORD_TYPES_FILTERED_ON_CHART to ENTITY_ACTIVITY,
            KEY_CATEGORIES_TYPES_FILTERED_ON_LIST to ENTITY_CATEGORY,
            KEY_CATEGORIES_TYPES_FILTERED_ON_CHART to ENTITY_CATEGORY,
            KEY_SELECTED_PREDEFINED_FILTERS to ENTITY_CATEGORY,
            KEY_TAGS_FILTERED_ON_LIST to ENTITY_RECORD_TAG,
            KEY_TAGS_FILTERED_ON_CHART to ENTITY_RECORD_TAG,
        )
    }
}
