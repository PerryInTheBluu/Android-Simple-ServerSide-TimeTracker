package com.example.util.simpletimetracker.data_sync.engine

import com.example.util.simpletimetracker.data_sync.api.ActivityDto
import com.example.util.simpletimetracker.data_sync.api.ClientCompatibilityDto
import com.example.util.simpletimetracker.data_sync.api.ClientVersionProvider
import com.example.util.simpletimetracker.data_sync.api.SyncApi
import com.example.util.simpletimetracker.data_sync.api.SyncPushItem
import com.example.util.simpletimetracker.data_sync.api.SyncPushRequest
import com.example.util.simpletimetracker.data_sync.api.TimeEntryDto
import com.example.util.simpletimetracker.data_sync.db.SyncConflictDBO
import com.example.util.simpletimetracker.data_sync.db.SyncConflictDao
import com.example.util.simpletimetracker.data_sync.db.SyncIdMapDBO
import com.example.util.simpletimetracker.data_sync.db.SyncIdMapDao
import com.example.util.simpletimetracker.data_sync.db.SyncStateDBO
import com.example.util.simpletimetracker.data_sync.db.SyncStateDao
import com.example.util.simpletimetracker.data_sync.keystore.SyncCredentialStore
import com.example.util.simpletimetracker.domain.category.model.Category
import com.example.util.simpletimetracker.domain.timetable.model.SubjectGoal
import com.example.util.simpletimetracker.domain.timetable.model.TimetableDay
import com.example.util.simpletimetracker.domain.timetable.model.TimetableEvent
import com.example.util.simpletimetracker.domain.timetable.model.TimetableEventOverride
import com.example.util.simpletimetracker.domain.timetable.model.TimetableTodo
import com.example.util.simpletimetracker.domain.timetable.repo.SubjectGoalRepo
import com.example.util.simpletimetracker.domain.timetable.repo.TimetableRepo
import com.example.util.simpletimetracker.domain.category.repo.CategoryRepo
import com.example.util.simpletimetracker.domain.category.repo.RecordTypeCategoryRepo
import com.example.util.simpletimetracker.domain.color.model.AppColor
import com.example.util.simpletimetracker.domain.notifications.interactor.LocalDataChangedBus
import com.example.util.simpletimetracker.domain.notifications.interactor.UpdateExternalViewsInteractor
import com.example.util.simpletimetracker.domain.prefs.interactor.PrefsInteractor
import com.example.util.simpletimetracker.domain.record.interactor.AddRunningRecordMediator
import com.example.util.simpletimetracker.domain.record.interactor.RemoveRunningRecordMediator
import com.example.util.simpletimetracker.domain.record.model.Record
import com.example.util.simpletimetracker.domain.record.model.RecordBase
import com.example.util.simpletimetracker.domain.record.repo.RecordRepo
import com.example.util.simpletimetracker.domain.record.repo.RunningRecordRepo
import com.example.util.simpletimetracker.domain.recordTag.model.CardTagOrder
import com.example.util.simpletimetracker.domain.recordTag.model.RecordTag
import com.example.util.simpletimetracker.domain.recordTag.model.RecordTagValueType
import com.example.util.simpletimetracker.domain.recordTag.repo.RecordTagRepo
import com.example.util.simpletimetracker.domain.recordTag.repo.RecordTypeToDefaultTagRepo
import com.example.util.simpletimetracker.domain.recordTag.repo.RecordTypeToTagRepo
import com.example.util.simpletimetracker.domain.recordType.interactor.SortCardsInteractor
import com.example.util.simpletimetracker.domain.recordType.model.CardOrder
import com.example.util.simpletimetracker.domain.recordType.model.RecordType
import com.example.util.simpletimetracker.domain.recordType.repo.RecordTypeRepo
import com.squareup.moshi.Moshi
import com.squareup.moshi.Types
import java.time.Instant
import java.time.OffsetDateTime
import java.time.format.DateTimeFormatter
import java.util.UUID
import kotlin.math.abs
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.withContext
import javax.inject.Inject
import javax.inject.Provider
import javax.inject.Singleton
import timber.log.Timber

enum class SyncStatus {
    NOT_CONFIGURED,
    SYNCED,
    PENDING,
    OFFLINE,
    ERROR,
    UPDATE_REQUIRED,
}

data class SyncUpdateNotice(
    val latestVersionName: String,
    val latestVersionCode: Int,
    val updateUrl: String,
    val updateRequired: Boolean,
    val message: String,
)

/**
 * Mirror based sync engine (v1.2, id mapped, running timers synced).
 *
 * Every local entity has a stable server wide unique sync id stored in
 * sync_id_map (a uuid for new entities; entities synced before the id map
 * existed keep their legacy "a<id>"/"e<id>" ids, seeded by the v3 database
 * migration). Local auto increment ids never reach the server, so several
 * devices can sync against the same account without id collisions.
 *
 * Push: only entities changed since the last successful push are sent, plus
 * tombstones for entities deleted locally since then.
 *
 * Pull: server deletions are applied locally, server edits are applied to
 * entities that did not change locally since the last push, and unknown
 * entities (created on the server or on another device) are imported.
 *
 * Timetable entities (events, per date overrides, free days, todos) and
 * subject hour goals sync as opaque app owned payloads, like categories
 * and tags; referenced local ids (event, activity) travel as sync ids
 * and are resolved on import. The server keeps deletions final: a
 * tombstone is never resurrected by a stale push without a delete.
 *
 * Running timers sync as time entries with a null end time: a timer started
 * on one device appears as running on every device, and stopping it on any
 * device removes the running entry (the stopping device pushes the finished
 * entry). If a timer is stopped on two devices before one of them syncs,
 * both create a finished entry for the same time span.
 *
 * Known limitations: activity renames coming from the server are not
 * applied because the activity repository has no update (local name wins
 * on the next push); record start time changes from the server are logged
 * to the conflict log instead of applied; stop times use the stopping
 * device's clock, so clock skew between devices shifts durations.
 */
@Singleton
class SyncEngine @Inject constructor(
    private val syncApi: SyncApi,
    private val credentialStore: SyncCredentialStore,
    private val recordTypeRepo: RecordTypeRepo,
    private val recordRepo: RecordRepo,
    private val runningRecordRepo: RunningRecordRepo,
    private val categoryRepo: CategoryRepo,
    private val recordTypeCategoryRepo: RecordTypeCategoryRepo,
    private val recordTagRepo: RecordTagRepo,
    private val recordTypeToTagRepo: RecordTypeToTagRepo,
    private val recordTypeToDefaultTagRepo: RecordTypeToDefaultTagRepo,
    private val timetableRepo: TimetableRepo,
    private val subjectGoalRepo: SubjectGoalRepo,
    private val appConfigSyncMapper: AppConfigSyncMapper,
    private val externalViewsInteractorProvider: Provider<UpdateExternalViewsInteractor>,
    private val addRunningRecordMediator: AddRunningRecordMediator,
    private val removeRunningRecordMediator: RemoveRunningRecordMediator,
    private val prefsInteractor: PrefsInteractor,
    private val sortCardsInteractor: SortCardsInteractor,
    private val syncStateDao: SyncStateDao,
    private val syncIdMapDao: SyncIdMapDao,
    private val syncConflictDao: SyncConflictDao,
    private val deltaCalculator: SyncDeltaCalculator,
    private val moshi: Moshi,
    private val clientVersionProvider: ClientVersionProvider,
) {

    private val _status = MutableStateFlow(SyncStatus.NOT_CONFIGURED)
    private val _updateNotice = MutableStateFlow<SyncUpdateNotice?>(null)

    private val tagListAdapter by lazy {
        moshi.adapter<List<Map<String, Any?>>>(
            Types.newParameterizedType(
                List::class.java,
                Types.newParameterizedType(Map::class.java, String::class.java, Any::class.java),
            ),
        )
    }

    private val stringListAdapter by lazy {
        moshi.adapter<List<String>>(
            Types.newParameterizedType(List::class.java, String::class.java),
        )
    }
    val status: StateFlow<SyncStatus> = _status
    val updateNotice: StateFlow<SyncUpdateNotice?> = _updateNotice

    private val syncMutex = Mutex()

    @Volatile
    private var hasPendingSyncRequest = false

    @Volatile
    var isPulling: Boolean = false
        private set

    suspend fun syncNow() = withContext(Dispatchers.IO) {
        if (!credentialStore.isConfigured) {
            _status.value = SyncStatus.NOT_CONFIGURED
            return@withContext
        }
        // Only one sync may run at a time: overlapping runs could cancel each
        // other mid apply and leave partially imported data behind.
        // If a sync is already running, remember that a new sync was requested
        // so it immediately runs a follow-up sync to catch changes made in-flight.
        if (!syncMutex.tryLock()) {
            hasPendingSyncRequest = true
            Timber.i("Sync already in progress, queued pending sync request")
            return@withContext
        }
        try {
            while (true) {
                hasPendingSyncRequest = false
                _status.value = SyncStatus.PENDING
                try {
                    if (_updateNotice.value?.updateRequired == true) {
                        pullServerChanges()
                    } else if (credentialStore.lastSyncMarker.isEmpty()) {
                        // On initial sync (e.g. fresh install + .backup restore), pull
                        // server state first so matching local items are adopted
                        // before pushing new UUIDs and creating duplicates.
                        pullServerChanges()
                        pushLocalChanges()
                        pullServerChanges()
                    } else {
                        pushLocalChanges()
                        pullServerChanges()
                    }
                    _status.value = if (_updateNotice.value?.updateRequired == true) {
                        SyncStatus.UPDATE_REQUIRED
                    } else {
                        SyncStatus.SYNCED
                    }
                } catch (e: Exception) {
                    val offline = e is java.io.IOException
                    Timber.e(e, "Sync failed")
                    _status.value = if (offline) SyncStatus.OFFLINE else SyncStatus.ERROR
                    break
                }
                if (!hasPendingSyncRequest) {
                    break
                }
            }
        } finally {
            syncMutex.unlock()
        }
    }

    suspend fun clearConflicts() = syncConflictDao.clear()

    suspend fun getConflicts(): List<SyncConflictDBO> = syncConflictDao.getAll()

    suspend fun getConflictsCount(): Int = syncConflictDao.count()

    private suspend fun pushLocalChanges() {
        // Load all records once. Records shorter than 1 minute are excluded
        // from the push but must NOT be deleted here: if the sync below
        // fails, the local data would be lost. Pruning belongs to the record
        // creation/stop flow, not to the sync path.
        val allRecords = recordRepo.getAll()
        val validRecords = allRecords.filter { record ->
            record.timeEnded <= 0 || (record.timeEnded - record.timeStarted) >= MIN_RECORD_DURATION_MILLIS
        }

        val mappings = loadMappings()
        val mirrorRows = syncStateDao.getAll().associateBy {
            deltaCalculator.key(it.entityType, it.entityId)
        }
        val candidates = buildCandidates(mappings, validRecords, mirrorRows)
        val mirror = mirrorRows.mapValues { it.value.contentHash }
        val delta = deltaCalculator.calculate(candidates, mirror)
        if (delta.upserts.isEmpty() && delta.tombstones.isEmpty()) return

        val items = buildPushItems(delta)
        // Entities the server did not understand (for example timetable
        // types on a server version that predates them) must stay out of
        // the mirror so the next sync pushes them again, instead of
        // silently marking them as synced.
        // Entities whose server tombstone won (e.g. local items revived by a
        // backup restore) are reconciled locally so they do not keep
        // producing tombstone_kept conflicts on every sync.
        val skipMirrorKeys = mutableSetOf<String>()
        var blockedByUpdateRequired = false
        for (batch in items.chunked(PUSH_BATCH)) {
            val response = syncApi.push(SyncPushRequest(items = batch))
            if (evaluateCompatibility(response.client_compatibility)) {
                blockedByUpdateRequired = true
                break
            }
            response.conflicts.forEach { conflict ->
                val conflictKey = deltaCalculator.key(conflict.entity_type, conflict.id)
                when (conflict.resolution) {
                    CONFLICT_UNKNOWN_TYPE -> {
                        skipMirrorKeys.add(conflictKey)
                        syncConflictDao.insert(
                            SyncConflictDBO(
                                entityType = conflict.entity_type,
                                entityId = conflict.id,
                                resolution = conflict.resolution,
                                detail = "",
                                createdAt = System.currentTimeMillis(),
                            ),
                        )
                    }
                    CONFLICT_TOMBSTONE_KEPT,
                    CONFLICT_STALE_RUNNING_IGNORED,
                    -> {
                        skipMirrorKeys.add(conflictKey)
                        if (conflict.entity_type == ENTITY_TIME_ENTRY) {
                            skipMirrorKeys.add(deltaCalculator.key(ENTITY_RUNNING_RECORD, conflict.id))
                        }
                        reconcileServerTombstone(conflict.entity_type, conflict.id, mappings)
                    }
                    else -> {
                        syncConflictDao.insert(
                            SyncConflictDBO(
                                entityType = conflict.entity_type,
                                entityId = conflict.id,
                                resolution = conflict.resolution,
                                detail = "",
                                createdAt = System.currentTimeMillis(),
                            ),
                        )
                    }
                }
            }
        }
        if (blockedByUpdateRequired) return
        // The tombstoned entities no longer exist locally; drop their
        // mappings and remove them from the mirror.
        delta.tombstones.forEach {
            syncIdMapDao.removeBySyncId(it.entityType, it.entityId)
            syncStateDao.remove(it.entityType, it.entityId)
        }
        val now = System.currentTimeMillis()
        val acceptedUpserts = delta.upserts
            .filterNot { deltaCalculator.key(it.entityType, it.entityId) in skipMirrorKeys }
            .map {
                SyncStateDBO(
                    entityType = it.entityType,
                    entityId = it.entityId,
                    contentHash = deltaCalculator.contentHash(it.payload),
                    syncedAt = now,
                )
            }
        if (acceptedUpserts.isNotEmpty()) {
            syncStateDao.insertAll(acceptedUpserts)
        }
    }

    private suspend fun reconcileServerTombstone(
        entityType: String,
        syncId: String,
        mappings: IdMappings,
    ) {
        val localId = mappings.localIdOf(entityType, syncId)
        Timber.i("Reconciling server tombstone for %s %s (localId=%s)", entityType, syncId, localId)
        when (entityType) {
            ENTITY_TIMETABLE_TODO -> {
                if (localId != null) timetableRepo.removeTodo(localId)
            }
            ENTITY_TIMETABLE_EVENT -> {
                if (localId != null) timetableRepo.removeEvent(localId)
            }
            ENTITY_TIMETABLE_OVERRIDE -> {
                if (localId != null) timetableRepo.removeOverride(localId)
            }
            ENTITY_TIMETABLE_DAY -> {
                if (localId != null) timetableRepo.removeDay(localId)
            }
            ENTITY_SUBJECT_GOAL -> {
                if (localId != null) subjectGoalRepo.remove(localId)
            }
            ENTITY_TIME_ENTRY -> {
                if (localId != null) recordRepo.remove(localId)
                val runningLocalId = mappings.localIdOf(ENTITY_RUNNING_RECORD, syncId)
                if (runningLocalId != null) {
                    if (runningRecordRepo.has(runningLocalId)) {
                        removeRunningRecordMediator.remove(typeId = runningLocalId)
                    }
                    mappings.forget(ENTITY_RUNNING_RECORD, syncId)
                    syncStateDao.remove(ENTITY_RUNNING_RECORD, syncId)
                }
            }
            ENTITY_CATEGORY -> {
                if (localId != null) {
                    recordTypeCategoryRepo.removeAll(categoryId = localId)
                    categoryRepo.remove(localId)
                }
            }
            ENTITY_RECORD_TAG -> {
                if (localId != null) recordTagRepo.remove(localId)
            }
            ENTITY_ACTIVITY -> {
                if (localId != null) {
                    recordRepo.getByType(setOf(localId)).forEach { record ->
                        mappings.existingSyncId(ENTITY_TIME_ENTRY, record.id)?.let { recordSyncId ->
                            mappings.forget(ENTITY_TIME_ENTRY, recordSyncId)
                            syncStateDao.remove(ENTITY_TIME_ENTRY, recordSyncId)
                        }
                    }
                    recordRepo.removeByType(localId)
                    recordTypeRepo.remove(localId)
                }
            }
        }
        mappings.forget(entityType, syncId)
        syncStateDao.remove(entityType, syncId)
    }

    private fun buildPushItems(delta: SyncDeltaCalculator.Delta): List<SyncPushItem> {
        val now = nowIso()

        // Running records travel as time entries with a null end time; the
        // server keeps treating them like any other entry.
        fun wireType(entityType: String): String =
            if (entityType == ENTITY_RUNNING_RECORD) ENTITY_TIME_ENTRY else entityType

        val upserts = delta.upserts.map { candidate ->
            SyncPushItem(
                entity_type = wireType(candidate.entityType),
                data = candidate.payload + ("updated_at" to now),
            )
        }
        val tombstones = delta.tombstones.map { candidate ->
            SyncPushItem(
                entity_type = wireType(candidate.entityType),
                data = mapOf(
                    "id" to candidate.entityId,
                    "updated_at" to now,
                    "deleted_at" to now,
                ),
            )
        }
        return upserts + tombstones
    }

    private suspend fun computeActivitySortOrderMap(): Map<Long, Int> {
        val sorted = sortCardsInteractor.sort(
            cardOrder = prefsInteractor.getCardOrder(),
            manualOrderProvider = { prefsInteractor.getCardOrderManual() },
            data = recordTypeRepo.getAll().map {
                SortCardsInteractor.DataHolder(
                    id = it.id,
                    name = it.name,
                    color = it.color,
                    data = it,
                )
            },
        )
        return sorted.mapIndexed { index, holder -> holder.id to index }.toMap()
    }

    private suspend fun computeCategorySortOrderMap(): Map<Long, Int> {
        val sorted = sortCardsInteractor.sort(
            cardOrder = prefsInteractor.getCategoryOrder(),
            manualOrderProvider = { prefsInteractor.getCategoryOrderManual() },
            data = categoryRepo.getAll().map {
                SortCardsInteractor.DataHolder(
                    id = it.id,
                    name = it.name,
                    color = it.color,
                    data = it,
                )
            },
        )
        return sorted.mapIndexed { index, holder -> holder.id to index }.toMap()
    }

    private suspend fun computeTagSortOrderMap(): Map<Long, Int> {
        val sorted = sortCardsInteractor.sortTags(
            cardTagOrder = prefsInteractor.getTagOrder(),
            manualOrderProvider = { prefsInteractor.getTagOrderManual() },
            activityOrderProvider = { prefsInteractor.getCardOrderManual() },
            data = recordTagRepo.getAll().map {
                SortCardsInteractor.DataHolder(
                    id = it.id,
                    name = it.name,
                    color = it.color,
                    data = it,
                )
            },
        )
        return sorted.mapIndexed { index, holder -> holder.id to index }.toMap()
    }

    private suspend fun buildCandidates(
        mappings: IdMappings,
        records: List<Record>,
        mirrorRows: Map<String, SyncStateDBO> = emptyMap(),
    ): List<SyncDeltaCalculator.Candidate> {
        val categoryOrderMap = computeCategorySortOrderMap()
        val tagOrderMap = computeTagSortOrderMap()
        val activityOrderMap = computeActivitySortOrderMap()
        val categoriesByTypeId = recordTypeCategoryRepo.getAll().groupBy(
            keySelector = { it.recordTypeId },
            valueTransform = { it.categoryId },
        )
        val typesByTagId = recordTypeToTagRepo.getAll().groupBy(
            keySelector = { it.tagId },
            valueTransform = { it.recordTypeId },
        )
        val defaultTypesByTagId = recordTypeToDefaultTagRepo.getAll().groupBy(
            keySelector = { it.tagId },
            valueTransform = { it.recordTypeId },
        )

        val categoryCandidates = categoryRepo.getAll().map { category ->
            val syncId = mappings.syncIdOf(ENTITY_CATEGORY, category.id)
            SyncDeltaCalculator.Candidate(
                entityType = ENTITY_CATEGORY,
                entityId = syncId,
                payload = categoryPayloadContent(
                    syncId = syncId,
                    name = category.name,
                    color = category.color.colorInt,
                    colorId = category.color.colorId,
                    note = category.note,
                    sortOrder = categoryOrderMap[category.id] ?: 0,
                ),
            )
        }
        val tagCandidates = recordTagRepo.getAll().map { tag ->
            val syncId = mappings.syncIdOf(ENTITY_RECORD_TAG, tag.id)
            val activitySyncIds = typesByTagId[tag.id].orEmpty()
                .map { mappings.syncIdOf(ENTITY_ACTIVITY, it) }
                .sorted()
            val defaultActivitySyncIds = defaultTypesByTagId[tag.id].orEmpty()
                .map { mappings.syncIdOf(ENTITY_ACTIVITY, it) }
                .sorted()
            val iconColorSourceActivitySyncId = tag.iconColorSource
                .takeIf { it != 0L }
                ?.let { mappings.syncIdOf(ENTITY_ACTIVITY, it) }
            SyncDeltaCalculator.Candidate(
                entityType = ENTITY_RECORD_TAG,
                entityId = syncId,
                payload = tagPayloadContent(
                    syncId = syncId,
                    name = tag.name,
                    icon = tag.icon,
                    color = tag.color.colorInt,
                    colorId = tag.color.colorId,
                    iconColorSourceActivitySyncId = iconColorSourceActivitySyncId,
                    note = tag.note,
                    archived = tag.archived,
                    valueType = tag.valueType.name,
                    valueSuffix = tag.valueSuffix,
                    sortOrder = tagOrderMap[tag.id] ?: 0,
                    activitySyncIds = activitySyncIds,
                    defaultActivitySyncIds = defaultActivitySyncIds,
                ),
            )
        }
        val typeCandidates = recordTypeRepo.getAll().map { type ->
            val syncId = mappings.syncIdOf(ENTITY_ACTIVITY, type.id)
            val categorySyncIds = categoriesByTypeId[type.id].orEmpty()
                .map { mappings.syncIdOf(ENTITY_CATEGORY, it) }
                .sorted()
            SyncDeltaCalculator.Candidate(
                entityType = ENTITY_ACTIVITY,
                entityId = syncId,
                payload = type.toPayloadContent(
                    syncId = syncId,
                    categorySyncIds = categorySyncIds,
                    sortOrder = activityOrderMap[type.id] ?: 0,
                ),
            )
        }
        val recordCandidates = records
            .filter { (it.timeEnded - it.timeStarted) >= MIN_RECORD_DURATION_MILLIS }
            .mapNotNull { record ->
                val syncId = mappings.syncIdOf(ENTITY_TIME_ENTRY, record.id)
                val typeSyncId = mappings.existingSyncId(ENTITY_ACTIVITY, record.typeId)
                    ?: return@mapNotNull null.also {
                        Timber.w("Record %s references unknown activity %s", record.id, record.typeId)
                    }
                SyncDeltaCalculator.Candidate(
                    entityType = ENTITY_TIME_ENTRY,
                    entityId = syncId,
                    payload = record.toPayloadContent(syncId, typeSyncId, tagsPayload(record.tags, mappings)),
                )
            }
        val runningCandidates = runningRecordRepo.getAll().mapNotNull { running ->
            val typeSyncId = mappings.existingSyncId(ENTITY_ACTIVITY, running.id)
                ?: return@mapNotNull null.also {
                    Timber.w("Running record %s references unknown activity", running.id)
                }
            val existingSyncId = mappings.existingSyncId(ENTITY_RUNNING_RECORD, running.id)
            if (existingSyncId != null) {
                val mirrorRow = mirrorRows[deltaCalculator.key(ENTITY_RUNNING_RECORD, existingSyncId)]
                if (mirrorRow != null && running.timeStarted > mirrorRow.syncedAt) {
                    // RunningRecord.id equals typeId; a restarted run of the same
                    // activity before the previous stop synced must get a fresh UUID.
                    mappings.forget(ENTITY_RUNNING_RECORD, existingSyncId)
                }
            }
            val syncId = mappings.syncIdOf(ENTITY_RUNNING_RECORD, running.id)
            SyncDeltaCalculator.Candidate(
                entityType = ENTITY_RUNNING_RECORD,
                entityId = syncId,
                payload = runningPayloadContent(
                    syncId = syncId,
                    typeSyncId = typeSyncId,
                    timeStarted = running.timeStarted,
                    comment = running.comment,
                    tags = tagsPayload(running.tags, mappings),
                ),
            )
        }
        val eventCandidates = timetableRepo.getAllEvents().map { event ->
            val syncId = mappings.syncIdOf(ENTITY_TIMETABLE_EVENT, event.id)
            SyncDeltaCalculator.Candidate(
                entityType = ENTITY_TIMETABLE_EVENT,
                entityId = syncId,
                payload = timetableEventPayloadContent(
                    syncId = syncId,
                    event = event,
                    activitySyncId = event.activityTypeId
                        ?.let { mappings.existingSyncId(ENTITY_ACTIVITY, it) },
                ),
            )
        }
        val overrideCandidates = timetableRepo.getAllOverrides().mapNotNull { override ->
            val eventSyncId = mappings.existingSyncId(ENTITY_TIMETABLE_EVENT, override.eventId)
                ?: return@mapNotNull null.also {
                    Timber.w("Timetable override references unknown event %s", override.eventId)
                }
            val syncId = mappings.syncIdOf(ENTITY_TIMETABLE_OVERRIDE, override.id)
            SyncDeltaCalculator.Candidate(
                entityType = ENTITY_TIMETABLE_OVERRIDE,
                entityId = syncId,
                payload = timetableOverridePayloadContent(
                    syncId = syncId,
                    override = override,
                    eventSyncId = eventSyncId,
                ),
            )
        }
        val dayCandidates = timetableRepo.getDays().map { day ->
            val syncId = mappings.syncIdOf(ENTITY_TIMETABLE_DAY, day.id)
            SyncDeltaCalculator.Candidate(
                entityType = ENTITY_TIMETABLE_DAY,
                entityId = syncId,
                payload = timetableDayPayloadContent(
                    syncId = syncId,
                    day = day,
                ),
            )
        }
        val todoCandidates = timetableRepo.getAllTodos().mapNotNull { todo ->
            val eventSyncId = if (todo.eventId == TimetableTodo.NO_EVENT_ID) {
                null
            } else {
                mappings.existingSyncId(ENTITY_TIMETABLE_EVENT, todo.eventId)
                    ?: return@mapNotNull null.also {
                        Timber.w("Timetable todo references unknown event %s", todo.eventId)
                    }
            }
            val activitySyncId = todo.activityTypeId?.let {
                mappings.existingSyncId(ENTITY_ACTIVITY, it)
            }
            val syncId = mappings.syncIdOf(ENTITY_TIMETABLE_TODO, todo.id)
            SyncDeltaCalculator.Candidate(
                entityType = ENTITY_TIMETABLE_TODO,
                entityId = syncId,
                payload = timetableTodoPayloadContent(
                    syncId = syncId,
                    todo = todo,
                    eventSyncId = eventSyncId,
                    activitySyncId = activitySyncId,
                ),
            )
        }
        val subjectGoalCandidates = subjectGoalRepo.getAll().mapNotNull { goal ->
            val activitySyncId = mappings.existingSyncId(ENTITY_ACTIVITY, goal.activityTypeId)
                ?: return@mapNotNull null.also {
                    Timber.w("Subject goal references unknown activity %s", goal.activityTypeId)
                }
            val syncId = mappings.syncIdOf(ENTITY_SUBJECT_GOAL, goal.activityTypeId)
            SyncDeltaCalculator.Candidate(
                entityType = ENTITY_SUBJECT_GOAL,
                entityId = syncId,
                payload = subjectGoalPayloadContent(
                    syncId = syncId,
                    goal = goal,
                    activitySyncId = activitySyncId,
                ),
            )
        }
        val appSettingsCandidate = SyncDeltaCalculator.Candidate(
            entityType = ENTITY_APP_SETTINGS,
            entityId = SINGLETON_CONFIG_ID,
            payload = appConfigSyncMapper.exportAppSettings(mappings),
        )
        val appConfigExtrasCandidate = SyncDeltaCalculator.Candidate(
            entityType = ENTITY_APP_CONFIG_EXTRAS,
            entityId = SINGLETON_CONFIG_ID,
            payload = appConfigSyncMapper.exportAppConfigExtras(mappings),
        )
        return categoryCandidates + tagCandidates + typeCandidates + recordCandidates + runningCandidates +
            eventCandidates + overrideCandidates + dayCandidates + todoCandidates + subjectGoalCandidates +
            appSettingsCandidate + appConfigExtrasCandidate
    }

    private suspend fun pullServerChanges() {
        val since = credentialStore.lastSyncMarker.takeIf { it.isNotEmpty() }
        val pulled = syncApi.pull(since)
        evaluateCompatibility(pulled.client_compatibility)
        val mappings = loadMappings()
        val mirror = syncStateDao.getAll().associateBy {
            deltaCalculator.key(it.entityType, it.entityId)
        }
        val categoryOrderMap = computeCategorySortOrderMap()
        val tagOrderMap = computeTagSortOrderMap()
        val activityOrderMap = computeActivitySortOrderMap()
        val updatedCategoryOrders = mutableMapOf<Long, Long>()
        val updatedTagOrders = mutableMapOf<Long, Long>()
        val updatedActivityOrders = mutableMapOf<Long, Long>()
        val localRecordsByType = recordRepo.getAll()
            .groupBy { it.typeId }
            .mapValues { it.value.toMutableList() }
            .toMutableMap()

        var configAppliedFromServer = false
        var pulledFutureFixedEntry = false
        var recordsChanged = false
        val entitiesChanged = pulled.categories.isNotEmpty() ||
            pulled.activities.isNotEmpty() ||
            pulled.tags.isNotEmpty() ||
            pulled.timetable_events.isNotEmpty() ||
            pulled.timetable_days.isNotEmpty() ||
            pulled.timetable_overrides.isNotEmpty() ||
            pulled.timetable_todos.isNotEmpty() ||
            pulled.subject_goals.isNotEmpty()
        var runningChanged = false
        val pullNowMillis = System.currentTimeMillis()
        val runningBeforePull = runningRecordRepo.getAll()
            .map { listOf(it.id, it.timeStarted, it.comment, it.tags) }
            .toSet()
        isPulling = true
        try {
            // Categories first (referenced by activities), then activities, then tags (may reference activities), then entries.
            pulled.categories.forEach { data ->
                applyServerCategory(data, mirror, mappings, categoryOrderMap, updatedCategoryOrders)
            }
            pulled.activities.forEach { activity ->
                applyServerActivity(activity, mirror, mappings, activityOrderMap, updatedActivityOrders)
            }
            pulled.tags.forEach { data ->
                applyServerTag(data, mirror, mappings, tagOrderMap, updatedTagOrders)
            }
            val tombstones = pulled.time_entries.filter { it.deleted_at != null }
            val finishedEntries = pulled.time_entries.filter { it.deleted_at == null && it.ended_at != null }
            val runningEntries = pulled.time_entries.filter { it.deleted_at == null && it.ended_at == null }
            (tombstones + finishedEntries + runningEntries).forEach { entry ->
                if (applyServerEntry(entry, mirror, mappings, localRecordsByType, pullNowMillis) { recordsChanged = true }) {
                    pulledFutureFixedEntry = true
                }
            }
            // Timetable entities after their referenced activities and in
            // dependency order: events before their overrides and todos.
            pulled.timetable_events.forEach { data -> applyServerTimetableEvent(data, mirror, mappings) }
            pulled.timetable_days.forEach { data -> applyServerTimetableDay(data, mirror, mappings) }
            pulled.timetable_overrides.forEach { data -> applyServerTimetableOverride(data, mirror, mappings) }
            pulled.timetable_todos.forEach { data -> applyServerTimetableTodo(data, mirror, mappings) }
            pulled.subject_goals.forEach { data -> applyServerSubjectGoal(data, mirror, mappings) }

            if (deduplicateUnmappedLocalRecords(mappings, localRecordsByType)) {
                recordsChanged = true
            }

            if (updatedCategoryOrders.isNotEmpty()) {
                val merged = categoryOrderMap.mapValues { it.value.toLong() }.toMutableMap()
                merged.putAll(updatedCategoryOrders)
                prefsInteractor.setCategoryOrderManual(merged)
                prefsInteractor.setCategoryOrder(CardOrder.MANUAL)
            }
            if (updatedTagOrders.isNotEmpty()) {
                val merged = tagOrderMap.mapValues { it.value.toLong() }.toMutableMap()
                merged.putAll(updatedTagOrders)
                prefsInteractor.setTagOrderManual(merged)
                prefsInteractor.setTagOrder(CardTagOrder.MANUAL)
            }
            if (updatedActivityOrders.isNotEmpty()) {
                val merged = activityOrderMap.mapValues { it.value.toLong() }.toMutableMap()
                merged.putAll(updatedActivityOrders)
                prefsInteractor.setCardOrderManual(merged)
                prefsInteractor.setCardOrder(CardOrder.MANUAL)
            }

            // Apply app settings & config extras last so all activity/category/tag UUIDs
            // resolve cleanly and the user's synced sort mode overrides the fallback MANUAL.
            pulled.app_settings.forEach { data ->
                if (applyServerAppSettings(data, mirror, mappings)) {
                    configAppliedFromServer = true
                }
            }
            pulled.app_config_extras.forEach { data ->
                if (applyServerAppConfigExtras(data, mirror, mappings)) {
                    configAppliedFromServer = true
                }
            }

            pulled.active_running_entries?.let { activeRunning ->
                reconcileActiveRunningEntries(
                    serverActiveRunning = activeRunning,
                    mappings = mappings,
                    pullStartMillis = pullNowMillis,
                    localRecordsByType = localRecordsByType,
                )
            }

            val runningAfterPull = runningRecordRepo.getAll()
                .map { listOf(it.id, it.timeStarted, it.comment, it.tags) }
                .toSet()
            runningChanged = runningAfterPull != runningBeforePull

            if (configAppliedFromServer ||
                runningChanged ||
                recordsChanged ||
                entitiesChanged ||
                updatedCategoryOrders.isNotEmpty() ||
                updatedTagOrders.isNotEmpty() ||
                updatedActivityOrders.isNotEmpty()
            ) {
                // Published while isPulling == true so UI updates immediately without triggering a push loop.
                LocalDataChangedBus.publish()
            }
        } finally {
            isPulling = false
        }
        credentialStore.lastSyncMarker = pulled.server_time ?: nowIso()
        if (configAppliedFromServer) {
            externalViewsInteractorProvider.get().onVacationStateChanged()
            externalViewsInteractorProvider.get().onBackupRestore()
        } else if (recordsChanged || runningChanged) {
            externalViewsInteractorProvider.get().onSyncDataChanged()
        }
        if (pulledFutureFixedEntry && !configAppliedFromServer && !recordsChanged && !runningChanged) {
            externalViewsInteractorProvider.get().onInstantRecordAdd()
        }
    }

    private suspend fun applyServerCategory(
        data: Map<String, Any?>,
        mirror: Map<String, SyncStateDBO>,
        mappings: IdMappings,
        categoryOrderMap: Map<Long, Int>,
        updatedCategoryOrders: MutableMap<Long, Long>,
    ) {
        val syncId = data["id"] as? String ?: return
        val localId = mappings.localIdOf(ENTITY_CATEGORY, syncId)

        if (data["deleted_at"] != null) {
            if (localId != null) {
                recordTypeCategoryRepo.removeAll(categoryId = localId)
                categoryRepo.remove(localId)
                mappings.forget(ENTITY_CATEGORY, syncId)
                syncStateDao.remove(ENTITY_CATEGORY, syncId)
            }
            return
        }

        val serverSortOrder = (data["sort_order"] as? Number)?.toInt()

        if (localId != null) {
            val local = categoryRepo.get(localId) ?: return
            val localSortOrder = categoryOrderMap[localId] ?: 0
            val localHash = deltaCalculator.contentHash(
                categoryPayloadContent(
                    syncId = syncId,
                    name = local.name,
                    color = local.color.colorInt,
                    colorId = local.color.colorId,
                    note = local.note,
                    sortOrder = localSortOrder,
                ),
            )
            val mirrorHash = mirror[deltaCalculator.key(ENTITY_CATEGORY, syncId)]?.contentHash
            if (mirrorHash != null && mirrorHash == localHash) {
                val name = data["name"] as? String ?: local.name
                val color = data["color"] as? String ?: local.color.colorInt
                val colorId = (data["color_id"] as? Double)?.toInt() ?: local.color.colorId
                val note = data["note"] as? String ?: local.note
                val resolvedSortOrder = serverSortOrder ?: localSortOrder
                val updated = local.copy(
                    name = name,
                    color = AppColor(colorId = colorId, colorInt = color),
                    note = note,
                )
                if (updated != local) {
                    categoryRepo.add(updated)
                }
                if (serverSortOrder != null && serverSortOrder != localSortOrder) {
                    updatedCategoryOrders[localId] = serverSortOrder.toLong()
                }
                insertMirror(
                    ENTITY_CATEGORY,
                    syncId,
                    categoryPayloadContent(syncId, name, color, colorId, note, resolvedSortOrder),
                )
            }
            return
        }

        val name = data["name"] as? String ?: return
        val color = data["color"] as? String ?: ""
        val colorId = (data["color_id"] as? Double)?.toInt() ?: 0
        val note = data["note"] as? String ?: ""
        val resolvedSortOrder = serverSortOrder ?: categoryOrderMap.size
        val unmappedMatch = categoryRepo.getAll().firstOrNull {
            mappings.existingSyncId(ENTITY_CATEGORY, it.id) == null &&
                it.name.trim().equals(name.trim(), ignoreCase = true)
        }
        val targetLocalId = if (unmappedMatch != null) {
            Timber.i("Adopting existing local category %d for sync %s", unmappedMatch.id, syncId)
            val updated = unmappedMatch.copy(
                name = name,
                color = AppColor(colorId = colorId, colorInt = color),
                note = note,
            )
            if (updated != unmappedMatch) {
                categoryRepo.add(updated)
            }
            unmappedMatch.id
        } else {
            Timber.i("Importing category %s from sync", syncId)
            categoryRepo.add(
                Category(
                    name = name,
                    color = AppColor(colorId = colorId, colorInt = color),
                    note = note,
                ),
            )
        }
        mappings.remember(ENTITY_CATEGORY, targetLocalId, syncId)
        if (serverSortOrder != null) {
            updatedCategoryOrders[targetLocalId] = serverSortOrder.toLong()
        }
        insertMirror(ENTITY_CATEGORY, syncId, categoryPayloadContent(syncId, name, color, colorId, note, resolvedSortOrder))
    }

    private suspend fun applyServerTimetableEvent(
        data: Map<String, Any?>,
        mirror: Map<String, SyncStateDBO>,
        mappings: IdMappings,
    ) {
        val syncId = data["id"] as? String ?: return
        val localId = mappings.localIdOf(ENTITY_TIMETABLE_EVENT, syncId)

        if (data["deleted_at"] != null) {
            if (localId != null) {
                timetableRepo.removeEvent(localId)
                mappings.forget(ENTITY_TIMETABLE_EVENT, syncId)
                syncStateDao.remove(ENTITY_TIMETABLE_EVENT, syncId)
            }
            return
        }

        val activitySyncId = data["activity_sync_id"] as? String
        val activityLocalId = activitySyncId?.let { mappings.localIdOf(ENTITY_ACTIVITY, it) }

        if (localId != null) {
            val existing = timetableRepo.getAllEvents().firstOrNull { it.id == localId }
            if (existing != null) {
                val existingActivitySyncId = existing.activityTypeId?.let { mappings.existingSyncId(ENTITY_ACTIVITY, it) }
                val localHash = deltaCalculator.contentHash(
                    timetableEventPayloadContent(syncId, existing, existingActivitySyncId),
                )
                val mirrorHash = mirror[deltaCalculator.key(ENTITY_TIMETABLE_EVENT, syncId)]?.contentHash
                if (mirrorHash != null && mirrorHash == localHash) {
                    val name = data["name"] as? String ?: existing.name
                    val dayOfWeek = (data["day_of_week"] as? Double)?.toInt() ?: existing.dayOfWeek
                    val startTime = (data["start_time"] as? Double)?.toInt() ?: existing.startTime
                    val endTime = (data["end_time"] as? Double)?.toInt() ?: existing.endTime
                    val room = data["room"] as? String ?: existing.room
                    val typeOrdinal = (data["type"] as? Double)?.toInt() ?: existing.type.ordinal
                    val type = TimetableEvent.Type.entries.getOrNull(typeOrdinal) ?: existing.type
                    val comment = data["comment"] as? String ?: existing.comment
                    val updated = existing.copy(
                        name = name,
                        dayOfWeek = dayOfWeek,
                        startTime = startTime,
                        endTime = endTime,
                        room = room,
                        type = type,
                        comment = comment,
                        activityTypeId = activityLocalId,
                    )
                    if (updated != existing) {
                        timetableRepo.addEvent(updated)
                    }
                    insertMirror(ENTITY_TIMETABLE_EVENT, syncId, syncPayloadOf(data))
                }
            }
            return
        }

        val name = data["name"] as? String ?: return
        val typeOrdinal = (data["type"] as? Double)?.toInt() ?: 0
        val type = TimetableEvent.Type.entries.getOrNull(typeOrdinal) ?: TimetableEvent.Type.LECTURE
        val dayOfWeek = (data["day_of_week"] as? Double)?.toInt() ?: 1
        val startTime = (data["start_time"] as? Double)?.toInt() ?: 0
        val endTime = (data["end_time"] as? Double)?.toInt() ?: 0
        val room = data["room"] as? String ?: ""
        val comment = data["comment"] as? String ?: ""
        val unmappedMatch = timetableRepo.getAllEvents().firstOrNull {
            mappings.existingSyncId(ENTITY_TIMETABLE_EVENT, it.id) == null &&
                it.dayOfWeek == dayOfWeek &&
                it.startTime == startTime &&
                it.endTime == endTime &&
                it.name.trim().equals(name.trim(), ignoreCase = true)
        }
        val targetLocalId = if (unmappedMatch != null) {
            Timber.i("Adopting existing local timetable event %d for sync %s", unmappedMatch.id, syncId)
            val updated = unmappedMatch.copy(
                room = room,
                type = type,
                comment = comment,
                activityTypeId = activityLocalId ?: unmappedMatch.activityTypeId,
            )
            if (updated != unmappedMatch) {
                timetableRepo.addEvent(updated)
            }
            unmappedMatch.id
        } else {
            Timber.i("Importing timetable event %s from sync", syncId)
            timetableRepo.addEvent(
                TimetableEvent(
                    name = name,
                    dayOfWeek = dayOfWeek,
                    startTime = startTime,
                    endTime = endTime,
                    room = room,
                    type = type,
                    comment = comment,
                    activityTypeId = activityLocalId,
                ),
            )
        }
        mappings.remember(ENTITY_TIMETABLE_EVENT, targetLocalId, syncId)
        insertMirror(ENTITY_TIMETABLE_EVENT, syncId, syncPayloadOf(data))
    }

    private suspend fun applyServerTimetableDay(
        data: Map<String, Any?>,
        mirror: Map<String, SyncStateDBO>,
        mappings: IdMappings,
    ) {
        val syncId = data["id"] as? String ?: return
        val localId = mappings.localIdOf(ENTITY_TIMETABLE_DAY, syncId)

        if (data["deleted_at"] != null) {
            if (localId != null) {
                timetableRepo.removeDay(localId)
                mappings.forget(ENTITY_TIMETABLE_DAY, syncId)
                syncStateDao.remove(ENTITY_TIMETABLE_DAY, syncId)
            }
            return
        }

        if (localId != null) {
            val existing = timetableRepo.getDays().firstOrNull { it.id == localId }
            if (existing != null) {
                val localHash = deltaCalculator.contentHash(
                    timetableDayPayloadContent(syncId, existing),
                )
                val mirrorHash = mirror[deltaCalculator.key(ENTITY_TIMETABLE_DAY, syncId)]?.contentHash
                if (mirrorHash != null && mirrorHash == localHash) {
                    val freeDay = data["free_day"] as? Boolean ?: existing.freeDay
                    val note = data["note"] as? String ?: existing.note
                    val updated = existing.copy(freeDay = freeDay, note = note)
                    if (updated != existing) {
                        timetableRepo.addDay(updated)
                    }
                    insertMirror(ENTITY_TIMETABLE_DAY, syncId, syncPayloadOf(data))
                }
            }
            return
        }

        val date = data["date"] as? String ?: return
        Timber.i("Importing timetable day %s from sync", syncId)
        val newLocalId = timetableRepo.addDay(
            TimetableDay(
                date = date,
                freeDay = data["free_day"] as? Boolean ?: false,
                note = data["note"] as? String ?: "",
            ),
        )
        mappings.remember(ENTITY_TIMETABLE_DAY, newLocalId, syncId)
        insertMirror(ENTITY_TIMETABLE_DAY, syncId, syncPayloadOf(data))
    }

    private suspend fun applyServerTimetableOverride(
        data: Map<String, Any?>,
        mirror: Map<String, SyncStateDBO>,
        mappings: IdMappings,
    ) {
        val syncId = data["id"] as? String ?: return
        val localId = mappings.localIdOf(ENTITY_TIMETABLE_OVERRIDE, syncId)

        if (data["deleted_at"] != null) {
            if (localId != null) {
                timetableRepo.removeOverride(localId)
                mappings.forget(ENTITY_TIMETABLE_OVERRIDE, syncId)
                syncStateDao.remove(ENTITY_TIMETABLE_OVERRIDE, syncId)
            }
            return
        }

        val eventSyncId = data["event_sync_id"] as? String ?: return
        val eventLocalId = mappings.localIdOf(ENTITY_TIMETABLE_EVENT, eventSyncId) ?: return

        if (localId != null) {
            val existing = timetableRepo.getAllOverrides().firstOrNull { it.id == localId }
            if (existing != null) {
                val localHash = deltaCalculator.contentHash(
                    timetableOverridePayloadContent(syncId, existing, eventSyncId),
                )
                val mirrorHash = mirror[deltaCalculator.key(ENTITY_TIMETABLE_OVERRIDE, syncId)]?.contentHash
                if (mirrorHash != null && mirrorHash == localHash) {
                    val updated = existing.copy(
                        eventId = eventLocalId,
                        room = data["room"] as? String ?: existing.room,
                        startTime = (data["start_time"] as? Double)?.toInt() ?: existing.startTime,
                        endTime = (data["end_time"] as? Double)?.toInt() ?: existing.endTime,
                        cancelled = data["cancelled"] as? Boolean ?: existing.cancelled,
                        note = data["note"] as? String ?: existing.note,
                    )
                    if (updated != existing) {
                        timetableRepo.addOverride(updated)
                    }
                    insertMirror(ENTITY_TIMETABLE_OVERRIDE, syncId, syncPayloadOf(data))
                }
            }
            return
        }

        val date = data["date"] as? String ?: return
        Timber.i("Importing timetable override %s from sync", syncId)
        val newLocalId = timetableRepo.addOverride(
            TimetableEventOverride(
                date = date,
                eventId = eventLocalId,
                room = data["room"] as? String ?: "",
                startTime = (data["start_time"] as? Double)?.toInt() ?: 0,
                endTime = (data["end_time"] as? Double)?.toInt() ?: 0,
                cancelled = data["cancelled"] as? Boolean ?: false,
                note = data["note"] as? String ?: "",
            ),
        )
        mappings.remember(ENTITY_TIMETABLE_OVERRIDE, newLocalId, syncId)
        insertMirror(ENTITY_TIMETABLE_OVERRIDE, syncId, syncPayloadOf(data))
    }

    private suspend fun applyServerTimetableTodo(
        data: Map<String, Any?>,
        mirror: Map<String, SyncStateDBO>,
        mappings: IdMappings,
    ) {
        val syncId = data["id"] as? String ?: return
        val localId = mappings.localIdOf(ENTITY_TIMETABLE_TODO, syncId)

        if (data["deleted_at"] != null) {
            if (localId != null) {
                timetableRepo.removeTodo(localId)
                mappings.forget(ENTITY_TIMETABLE_TODO, syncId)
                syncStateDao.remove(ENTITY_TIMETABLE_TODO, syncId)
            }
            return
        }

        val done = data["done"] as? Boolean ?: false
        val eventSyncId = (data["event_sync_id"] as? String)?.takeIf { it.isNotBlank() }
        val eventLocalId = if (eventSyncId == null) {
            TimetableTodo.NO_EVENT_ID
        } else {
            mappings.localIdOf(ENTITY_TIMETABLE_EVENT, eventSyncId) ?: return
        }
        val activitySyncId = (data["activity_sync_id"] as? String)?.takeIf { it.isNotBlank() }
        val activityLocalId = activitySyncId?.let { mappings.localIdOf(ENTITY_ACTIVITY, it) }
        val date = (data["date"] as? String)?.takeIf { it.isNotBlank() }
        val text = data["text"] as? String ?: ""
        val notes = data["notes"] as? String ?: ""
        val priority = (data["priority"] as? Number)?.toInt() ?: TimetableTodo.PRIORITY_NORMAL
        val typeOrdinal = (data["type"] as? Number)?.toInt() ?: TimetableTodo.Type.GENERAL.ordinal
        val type = TimetableTodo.Type.entries.getOrNull(typeOrdinal) ?: TimetableTodo.Type.GENERAL

        if (localId != null) {
            val existing = timetableRepo.getAllTodos().firstOrNull { it.id == localId }
            if (existing != null) {
                val existingEventSyncId = if (existing.eventId == TimetableTodo.NO_EVENT_ID) {
                    null
                } else {
                    mappings.existingSyncId(ENTITY_TIMETABLE_EVENT, existing.eventId)
                }
                val existingActivitySyncId = existing.activityTypeId?.let {
                    mappings.existingSyncId(ENTITY_ACTIVITY, it)
                }
                if (existing.eventId == TimetableTodo.NO_EVENT_ID || existingEventSyncId != null) {
                    val localHash = deltaCalculator.contentHash(
                        timetableTodoPayloadContent(
                            syncId = syncId,
                            todo = existing,
                            eventSyncId = existingEventSyncId,
                            activitySyncId = existingActivitySyncId,
                        ),
                    )
                    val mirrorHash = mirror[deltaCalculator.key(ENTITY_TIMETABLE_TODO, syncId)]?.contentHash
                    if (mirrorHash != null && mirrorHash == localHash) {
                        val updated = existing.copy(
                            eventId = eventLocalId,
                            date = date,
                            text = text,
                            done = done,
                            type = type,
                            priority = priority,
                            notes = notes,
                            activityTypeId = activityLocalId,
                        )
                        if (updated != existing) {
                            timetableRepo.addTodo(updated)
                        }
                        insertMirror(
                            ENTITY_TIMETABLE_TODO,
                            syncId,
                            timetableTodoPayloadContent(syncId, updated, eventSyncId, activitySyncId),
                        )
                    } else if (mirrorHash != null && mirrorHash != localHash && existing.done != done) {
                        syncConflictDao.insert(
                            SyncConflictDBO(
                                entityType = ENTITY_TIMETABLE_TODO,
                                entityId = syncId,
                                resolution = RESOLUTION_LOCAL_KEPT_NAME,
                                detail = "concurrent edit on todo done: local '${existing.done}' vs server '$done'",
                                createdAt = System.currentTimeMillis(),
                            ),
                        )
                    }
                }
            }
            return
        }

        val unmappedMatch = timetableRepo.getAllTodos().firstOrNull {
            mappings.existingSyncId(ENTITY_TIMETABLE_TODO, it.id) == null &&
                it.eventId == eventLocalId &&
                it.date == date &&
                it.type == type &&
                it.text.trim().equals(text.trim(), ignoreCase = true)
        }
        val resolvedTodo = if (unmappedMatch != null) {
            Timber.i("Adopting existing local timetable todo %d for sync %s", unmappedMatch.id, syncId)
            val updated = unmappedMatch.copy(
                text = text,
                done = done,
                priority = priority,
                notes = notes.ifEmpty { unmappedMatch.notes },
                activityTypeId = activityLocalId ?: unmappedMatch.activityTypeId,
            )
            if (updated != unmappedMatch) {
                timetableRepo.addTodo(updated)
            }
            updated
        } else {
            Timber.i("Importing timetable todo %s from sync", syncId)
            val created = TimetableTodo(
                eventId = eventLocalId,
                date = date,
                text = text,
                done = done,
                type = type,
                priority = priority,
                notes = notes,
                activityTypeId = activityLocalId,
            )
            val newLocalId = timetableRepo.addTodo(created)
            created.copy(id = newLocalId)
        }
        mappings.remember(ENTITY_TIMETABLE_TODO, resolvedTodo.id, syncId)
        insertMirror(
            ENTITY_TIMETABLE_TODO,
            syncId,
            timetableTodoPayloadContent(syncId, resolvedTodo, eventSyncId, activitySyncId),
        )
    }

    private suspend fun applyServerSubjectGoal(
        data: Map<String, Any?>,
        mirror: Map<String, SyncStateDBO>,
        mappings: IdMappings,
    ) {
        val syncId = data["id"] as? String ?: return
        val activitySyncId = data["activity_sync_id"] as? String ?: return
        val activityLocalId = mappings.localIdOf(ENTITY_ACTIVITY, activitySyncId) ?: return
        val localGoal = subjectGoalRepo.get(activityLocalId)

        if (data["deleted_at"] != null) {
            if (localGoal != null) {
                subjectGoalRepo.remove(activityLocalId)
                mappings.forget(ENTITY_SUBJECT_GOAL, syncId)
                syncStateDao.remove(ENTITY_SUBJECT_GOAL, syncId)
            }
            return
        }

        val targetSeconds = (data["target_seconds"] as? Double)?.toLong() ?: 0L
        val ects = (data["ects"] as? Double)

        if (localGoal != null) {
            val localHash = deltaCalculator.contentHash(
                subjectGoalPayloadContent(
                    syncId = syncId,
                    goal = localGoal,
                    activitySyncId = activitySyncId,
                ),
            )
            val mirrorHash = mirror[deltaCalculator.key(ENTITY_SUBJECT_GOAL, syncId)]?.contentHash
            if (mirrorHash != null && mirrorHash == localHash) {
                subjectGoalRepo.set(
                    SubjectGoal(
                        activityTypeId = activityLocalId,
                        targetSeconds = targetSeconds,
                        ects = ects,
                    ),
                )
                insertMirror(ENTITY_SUBJECT_GOAL, syncId, syncPayloadOf(data))
            } else if (mirrorHash != null && mirrorHash != localHash && (localGoal.targetSeconds != targetSeconds || localGoal.ects != ects)) {
                syncConflictDao.insert(
                    SyncConflictDBO(
                        entityType = ENTITY_SUBJECT_GOAL,
                        entityId = syncId,
                        resolution = RESOLUTION_LOCAL_KEPT_NAME,
                        detail = "concurrent edit on subject goal: local ${localGoal.targetSeconds}s vs server ${targetSeconds}s",
                        createdAt = System.currentTimeMillis(),
                    ),
                )
            }
            return
        }

        Timber.i("Importing subject goal %s from sync", syncId)
        subjectGoalRepo.set(
            SubjectGoal(
                activityTypeId = activityLocalId,
                targetSeconds = targetSeconds,
                ects = ects,
            ),
        )
        mappings.remember(ENTITY_SUBJECT_GOAL, activityLocalId, syncId)
        insertMirror(ENTITY_SUBJECT_GOAL, syncId, syncPayloadOf(data))
    }

    private suspend fun applyServerTag(
        data: Map<String, Any?>,
        mirror: Map<String, SyncStateDBO>,
        mappings: IdMappings,
        tagOrderMap: Map<Long, Int>,
        updatedTagOrders: MutableMap<Long, Long>,
    ) {
        val syncId = data["id"] as? String ?: return
        val localId = mappings.localIdOf(ENTITY_RECORD_TAG, syncId)

        if (data["deleted_at"] != null) {
            if (localId != null) {
                recordTagRepo.remove(localId)
                mappings.forget(ENTITY_RECORD_TAG, syncId)
                syncStateDao.remove(ENTITY_RECORD_TAG, syncId)
            }
            return
        }

        val serverSortOrder = (data["sort_order"] as? Number)?.toInt()
        val serverActivitySyncIds = (data["activity_ids"] as? List<*>)
            ?.mapNotNull { it as? String }
            ?.sorted()
        val serverDefaultActivitySyncIds = (data["default_activity_ids"] as? List<*>)
            ?.mapNotNull { it as? String }
            ?.sorted()

        if (localId != null) {
            val local = recordTagRepo.get(localId) ?: return
            val localSortOrder = tagOrderMap[localId] ?: 0
            val localActivitySyncIds = recordTypeToTagRepo.getTypeIdsByTag(localId)
                .mapNotNull { mappings.existingSyncId(ENTITY_ACTIVITY, it) }
                .sorted()
            val localDefaultActivitySyncIds = recordTypeToDefaultTagRepo.getTypeIdsByTag(localId)
                .mapNotNull { mappings.existingSyncId(ENTITY_ACTIVITY, it) }
                .sorted()
            val localIconColorSourceSyncId = local.iconColorSource
                .takeIf { it != 0L }
                ?.let { mappings.existingSyncId(ENTITY_ACTIVITY, it) }
            val localHash = deltaCalculator.contentHash(
                tagPayloadContent(
                    syncId = syncId,
                    name = local.name,
                    icon = local.icon,
                    color = local.color.colorInt,
                    colorId = local.color.colorId,
                    iconColorSourceActivitySyncId = localIconColorSourceSyncId,
                    note = local.note,
                    archived = local.archived,
                    valueType = local.valueType.name,
                    valueSuffix = local.valueSuffix,
                    sortOrder = localSortOrder,
                    activitySyncIds = localActivitySyncIds,
                    defaultActivitySyncIds = localDefaultActivitySyncIds,
                ),
            )
            val mirrorHash = mirror[deltaCalculator.key(ENTITY_RECORD_TAG, syncId)]?.contentHash
            if (mirrorHash != null && mirrorHash == localHash) {
                val name = data["name"] as? String ?: local.name
                val icon = data["icon"] as? String ?: local.icon
                val color = data["color"] as? String ?: local.color.colorInt
                val colorId = (data["color_id"] as? Number)?.toInt() ?: local.color.colorId
                val resolvedIconColorSource = resolveIconColorSource(
                    data = data,
                    mappings = mappings,
                    fallback = local.iconColorSource,
                )
                val resolvedIconColorSourceSyncId = resolvedIconColorSource
                    .takeIf { it != 0L }
                    ?.let { mappings.existingSyncId(ENTITY_ACTIVITY, it) }
                val note = data["note"] as? String ?: local.note
                val archived = data["archived"] as? Boolean ?: local.archived
                val valueType = (data["value_type"] as? String)
                    ?.let { type -> RecordTagValueType.entries.firstOrNull { it.name == type } }
                    ?: local.valueType
                val valueSuffix = data["value_suffix"] as? String ?: local.valueSuffix
                val resolvedSortOrder = serverSortOrder ?: localSortOrder
                val resolvedActivitySyncIds = serverActivitySyncIds ?: localActivitySyncIds
                val resolvedDefaultActivitySyncIds = serverDefaultActivitySyncIds ?: localDefaultActivitySyncIds
                val updated = local.copy(
                    name = name,
                    icon = icon,
                    color = AppColor(colorId = colorId, colorInt = color),
                    iconColorSource = resolvedIconColorSource,
                    note = note,
                    archived = archived,
                    valueType = valueType,
                    valueSuffix = valueSuffix,
                )
                if (updated != local) {
                    recordTagRepo.add(updated)
                }
                if (serverActivitySyncIds != null) {
                    val targetTypeIds = serverActivitySyncIds.mapNotNull { mappings.localIdOf(ENTITY_ACTIVITY, it) }
                    val currentTypeIds = recordTypeToTagRepo.getTypeIdsByTag(localId)
                    val toAdd = (targetTypeIds - currentTypeIds).toList()
                    val toRemove = (currentTypeIds - targetTypeIds.toSet()).toList()
                    if (toAdd.isNotEmpty()) recordTypeToTagRepo.addTypes(localId, toAdd)
                    if (toRemove.isNotEmpty()) recordTypeToTagRepo.removeTypes(localId, toRemove)
                }
                if (serverDefaultActivitySyncIds != null) {
                    val targetDefaultIds = serverDefaultActivitySyncIds.mapNotNull { mappings.localIdOf(ENTITY_ACTIVITY, it) }
                    val currentDefaultIds = recordTypeToDefaultTagRepo.getTypeIdsByTag(localId)
                    val toAdd = (targetDefaultIds - currentDefaultIds).toList()
                    val toRemove = (currentDefaultIds - targetDefaultIds.toSet()).toList()
                    if (toAdd.isNotEmpty()) recordTypeToDefaultTagRepo.addTypes(localId, toAdd)
                    if (toRemove.isNotEmpty()) recordTypeToDefaultTagRepo.removeTypes(localId, toRemove)
                }
                if (serverSortOrder != null && serverSortOrder != localSortOrder) {
                    updatedTagOrders[localId] = serverSortOrder.toLong()
                }
                insertMirror(
                    ENTITY_RECORD_TAG,
                    syncId,
                    tagPayloadContent(
                        syncId = syncId,
                        name = name,
                        icon = icon,
                        color = color,
                        colorId = colorId,
                        iconColorSourceActivitySyncId = resolvedIconColorSourceSyncId,
                        note = note,
                        archived = archived,
                        valueType = valueType.name,
                        valueSuffix = valueSuffix,
                        sortOrder = resolvedSortOrder,
                        activitySyncIds = resolvedActivitySyncIds,
                        defaultActivitySyncIds = resolvedDefaultActivitySyncIds,
                    ),
                )
            }
            return
        }

        val name = data["name"] as? String ?: return
        val icon = data["icon"] as? String ?: ""
        val color = data["color"] as? String ?: ""
        val colorId = (data["color_id"] as? Number)?.toInt() ?: 0
        val note = data["note"] as? String ?: ""
        val archived = data["archived"] as? Boolean ?: false
        val valueSuffix = data["value_suffix"] as? String ?: ""
        val valueType = (data["value_type"] as? String)
            ?.let { type -> RecordTagValueType.entries.firstOrNull { it.name == type } }
            ?: RecordTagValueType.NONE
        val resolvedSortOrder = serverSortOrder ?: tagOrderMap.size
        val resolvedActivitySyncIds = serverActivitySyncIds ?: emptyList()
        val resolvedDefaultActivitySyncIds = serverDefaultActivitySyncIds ?: emptyList()

        val existingUnmapped = recordTagRepo.getAll().firstOrNull {
            mappings.existingSyncId(ENTITY_RECORD_TAG, it.id) == null &&
                it.name.trim().equals(name.trim(), ignoreCase = true)
        }
        val resolvedIconColorSource = resolveIconColorSource(
            data = data,
            mappings = mappings,
            fallback = existingUnmapped?.iconColorSource ?: 0L,
        )
        val resolvedIconColorSourceSyncId = resolvedIconColorSource
            .takeIf { it != 0L }
            ?.let { mappings.existingSyncId(ENTITY_ACTIVITY, it) }

        val targetLocalId = if (existingUnmapped != null) {
            Timber.i("Adopting existing unmapped record tag %d for sync %s", existingUnmapped.id, syncId)
            recordTagRepo.add(
                existingUnmapped.copy(
                    name = name,
                    icon = icon,
                    color = AppColor(colorId = colorId, colorInt = color),
                    iconColorSource = resolvedIconColorSource,
                    note = note,
                    archived = archived,
                    valueType = valueType,
                    valueSuffix = valueSuffix,
                ),
            )
            existingUnmapped.id
        } else {
            Timber.i("Importing record tag %s from sync", syncId)
            recordTagRepo.add(
                RecordTag(
                    name = name,
                    icon = icon,
                    color = AppColor(colorId = colorId, colorInt = color),
                    iconColorSource = resolvedIconColorSource,
                    note = note,
                    archived = archived,
                    valueType = valueType,
                    valueSuffix = valueSuffix,
                ),
            )
        }
        mappings.remember(ENTITY_RECORD_TAG, targetLocalId, syncId)
        val importedTypeIds = resolvedActivitySyncIds.mapNotNull { mappings.localIdOf(ENTITY_ACTIVITY, it) }
        recordTypeToTagRepo.removeAll(targetLocalId)
        if (importedTypeIds.isNotEmpty()) {
            val currentTypeIds = recordTypeToTagRepo.getTypeIdsByTag(targetLocalId)
            val toAdd = (importedTypeIds - currentTypeIds).toList()
            if (toAdd.isNotEmpty()) recordTypeToTagRepo.addTypes(targetLocalId, toAdd)
        }
        val importedDefaultTypeIds = resolvedDefaultActivitySyncIds.mapNotNull { mappings.localIdOf(ENTITY_ACTIVITY, it) }
        recordTypeToDefaultTagRepo.removeAll(targetLocalId)
        if (importedDefaultTypeIds.isNotEmpty()) {
            recordTypeToDefaultTagRepo.addTypes(targetLocalId, importedDefaultTypeIds)
        }
        if (serverSortOrder != null) {
            updatedTagOrders[targetLocalId] = serverSortOrder.toLong()
        }
        insertMirror(
            ENTITY_RECORD_TAG,
            syncId,
            tagPayloadContent(
                syncId = syncId,
                name = name,
                icon = icon,
                color = color,
                colorId = colorId,
                iconColorSourceActivitySyncId = resolvedIconColorSourceSyncId,
                note = note,
                archived = archived,
                valueType = valueType.name,
                valueSuffix = valueSuffix,
                sortOrder = resolvedSortOrder,
                activitySyncIds = resolvedActivitySyncIds,
                defaultActivitySyncIds = resolvedDefaultActivitySyncIds,
            ),
        )
    }

    private fun resolveIconColorSource(
        data: Map<String, Any?>,
        mappings: IdMappings,
        fallback: Long,
    ): Long {
        if (data.containsKey("icon_color_source_activity_sync_id")) {
            val sourceSyncId = (data["icon_color_source_activity_sync_id"] as? String)
                ?.takeIf { it.isNotBlank() }
                ?: return 0L
            return mappings.localIdOf(ENTITY_ACTIVITY, sourceSyncId) ?: 0L
        }
        return fallback
    }

    private suspend fun applyServerAppSettings(
        data: Map<String, Any?>,
        mirror: Map<String, SyncStateDBO>,
        mappings: IdMappings,
    ): Boolean {
        val syncId = data["id"] as? String ?: SINGLETON_CONFIG_ID
        if (data["deleted_at"] != null) return false

        val localPayload = appConfigSyncMapper.exportAppSettings(mappings)
        val localHash = deltaCalculator.contentHash(localPayload)
        val mirrorHash = mirror[deltaCalculator.key(ENTITY_APP_SETTINGS, syncId)]?.contentHash
        if (mirrorHash != null && mirrorHash != localHash) return false

        appConfigSyncMapper.importAppSettings(data, mappings)
        insertMirror(ENTITY_APP_SETTINGS, syncId, appConfigSyncMapper.exportAppSettings(mappings))
        return true
    }

    private suspend fun applyServerAppConfigExtras(
        data: Map<String, Any?>,
        mirror: Map<String, SyncStateDBO>,
        mappings: IdMappings,
    ): Boolean {
        val syncId = data["id"] as? String ?: SINGLETON_CONFIG_ID
        if (data["deleted_at"] != null) return false

        val localPayload = appConfigSyncMapper.exportAppConfigExtras(mappings)
        val localHash = deltaCalculator.contentHash(localPayload)
        val mirrorHash = mirror[deltaCalculator.key(ENTITY_APP_CONFIG_EXTRAS, syncId)]?.contentHash
        if (mirrorHash != null && mirrorHash != localHash) return false

        appConfigSyncMapper.importAppConfigExtras(data, mappings)
        insertMirror(ENTITY_APP_CONFIG_EXTRAS, syncId, appConfigSyncMapper.exportAppConfigExtras(mappings))
        return true
    }

    // The server adds updated_at and deleted_at; the local payload hash
    // never sees them.
    private fun syncPayloadOf(data: Map<String, Any?>): Map<String, Any?> =
        data.filterKeys { it != "updated_at" && it != "deleted_at" }

    private suspend fun insertMirror(
        entityType: String,
        syncId: String,
        payload: Map<String, Any?>,
    ) {
        syncStateDao.insertAll(
            listOf(
                SyncStateDBO(
                    entityType = entityType,
                    entityId = syncId,
                    contentHash = deltaCalculator.contentHash(payload),
                    syncedAt = System.currentTimeMillis(),
                ),
            ),
        )
    }

    private suspend fun applyServerActivity(
        activity: ActivityDto,
        mirror: Map<String, SyncStateDBO>,
        mappings: IdMappings,
        activityOrderMap: Map<Long, Int>,
        updatedActivityOrders: MutableMap<Long, Long>,
    ) {
        val localId = mappings.localIdOf(ENTITY_ACTIVITY, activity.id)

        if (activity.deleted_at != null) {
            if (localId != null) {
                // The server deleted the activity: remove it locally
                // together with its records and all related mappings.
                recordRepo.getByType(setOf(localId)).forEach { record ->
                    mappings.existingSyncId(ENTITY_TIME_ENTRY, record.id)?.let { recordSyncId ->
                        mappings.forget(ENTITY_TIME_ENTRY, recordSyncId)
                        syncStateDao.remove(ENTITY_TIME_ENTRY, recordSyncId)
                    }
                }
                recordRepo.removeByType(localId)
                recordTypeRepo.remove(localId)
                mappings.forget(ENTITY_ACTIVITY, activity.id)
                syncStateDao.remove(ENTITY_ACTIVITY, activity.id)
            }
            return
        }

        if (localId == null) {
            // Unknown activity: created on the server or another device.
            importActivity(activity, mappings, updatedActivityOrders)
            return
        }

        val local = recordTypeRepo.get(localId) ?: return
        val syncId = mappings.existingSyncId(ENTITY_ACTIVITY, localId) ?: return
        val localSortOrder = activityOrderMap[localId] ?: 0

        val localCategorySyncIds = recordTypeCategoryRepo.getCategoryIdsByType(localId)
            .mapNotNull { mappings.existingSyncId(ENTITY_CATEGORY, it) }
            .sorted()
        val localHash = deltaCalculator.contentHash(
            local.toPayloadContent(syncId, localCategorySyncIds, localSortOrder),
        )
        val mirrorHash = mirror[deltaCalculator.key(ENTITY_ACTIVITY, syncId)]?.contentHash
        if (mirrorHash != null && mirrorHash == localHash) {
            val updatedLocal = local.copy(
                name = activity.name,
                icon = activity.icon,
                color = AppColor(colorId = activity.color_id, colorInt = activity.color),
            )
            if (updatedLocal != local) {
                recordTypeRepo.add(updatedLocal)
            }
            if (activity.sort_order != localSortOrder) {
                updatedActivityOrders[localId] = activity.sort_order.toLong()
            }
            // Apply server side category assignment changes.
            val serverCategoryIds = decodeStringList(activity.category)
                .mapNotNull { mappings.localIdOf(ENTITY_CATEGORY, it) }
            val localCategoryIds = recordTypeCategoryRepo.getCategoryIdsByType(localId)
            val toAdd = (serverCategoryIds - localCategoryIds.toSet()).toList()
            val toRemove = (localCategoryIds - serverCategoryIds.toSet()).toList()
            if (toAdd.isNotEmpty()) recordTypeCategoryRepo.addCategories(localId, toAdd)
            if (toRemove.isNotEmpty()) recordTypeCategoryRepo.removeCategories(localId, toRemove)

            if (activity.archived && !local.hidden) {
                recordTypeRepo.archive(localId)
            } else if (!activity.archived && local.hidden) {
                recordTypeRepo.restore(localId)
            }

            insertMirror(
                ENTITY_ACTIVITY,
                activity.id,
                mapOf(
                    "id" to activity.id,
                    "name" to activity.name,
                    "icon" to activity.icon,
                    "color" to activity.color,
                    "color_id" to activity.color_id,
                    "sort_order" to activity.sort_order,
                    "archived" to activity.archived,
                    "category" to encodeStringList(decodeStringList(activity.category).sorted()),
                ),
            )
        } else if (mirrorHash != null && mirrorHash != localHash && activity.name != local.name) {
            syncConflictDao.insert(
                SyncConflictDBO(
                    entityType = ENTITY_ACTIVITY,
                    entityId = activity.id,
                    resolution = RESOLUTION_LOCAL_KEPT_NAME,
                    detail = "concurrent edit on activity name: local '${local.name}' vs server '${activity.name}'",
                    createdAt = System.currentTimeMillis(),
                ),
            )
        }
    }

    private suspend fun importActivity(
        activity: ActivityDto,
        mappings: IdMappings,
        updatedActivityOrders: MutableMap<Long, Long>,
    ) {
        val existingUnmapped = recordTypeRepo.getAll().firstOrNull {
            mappings.existingSyncId(ENTITY_ACTIVITY, it.id) == null &&
                it.name.trim().equals(activity.name.trim(), ignoreCase = true)
        }
        val localId = if (existingUnmapped != null) {
            Timber.i("Adopting existing unmapped activity %d for sync %s", existingUnmapped.id, activity.id)
            recordTypeRepo.add(
                existingUnmapped.copy(
                    name = activity.name,
                    icon = activity.icon,
                    color = AppColor(colorId = activity.color_id, colorInt = activity.color),
                    hidden = activity.archived,
                ),
            )
            existingUnmapped.id
        } else {
            Timber.i("Importing activity %s from sync", activity.id)
            recordTypeRepo.add(
                RecordType(
                    name = activity.name,
                    icon = activity.icon,
                    // Predefined app colors live in colorId; without it every
                    // imported activity would fall back to the same fallback
                    // color on the receiving device.
                    color = AppColor(colorId = activity.color_id, colorInt = activity.color),
                    defaultDuration = 0,
                    note = "",
                    hidden = activity.archived,
                ),
            )
        }
        mappings.remember(ENTITY_ACTIVITY, localId, activity.id)
        updatedActivityOrders[localId] = activity.sort_order.toLong()
        val categoryIds = decodeStringList(activity.category)
            .mapNotNull { mappings.localIdOf(ENTITY_CATEGORY, it) }
        if (categoryIds.isNotEmpty()) {
            val currentCategoryIds = recordTypeCategoryRepo.getCategoryIdsByType(localId)
            val toAdd = (categoryIds - currentCategoryIds.toSet()).toList()
            if (toAdd.isNotEmpty()) recordTypeCategoryRepo.addCategories(localId, toAdd)
        }
        insertMirror(
            ENTITY_ACTIVITY,
            activity.id,
            mapOf(
                "id" to activity.id,
                "name" to activity.name,
                "icon" to activity.icon,
                "color" to activity.color,
                "color_id" to activity.color_id,
                "sort_order" to activity.sort_order,
                "archived" to activity.archived,
                "category" to encodeStringList(decodeStringList(activity.category).sorted()),
            ),
        )
    }

    private suspend fun applyServerEntry(
        entry: TimeEntryDto,
        mirror: Map<String, SyncStateDBO>,
        mappings: IdMappings,
        localRecordsByType: MutableMap<Long, MutableList<Record>>,
        nowMillis: Long,
        onRecordMutated: () -> Unit = {},
    ): Boolean {
        // Entries without an end time are running timers started on
        // another device.
        if (entry.ended_at == null) {
            applyServerRunningEntry(entry, mappings, localRecordsByType)
            return false
        }

        val localId = mappings.localIdOf(ENTITY_TIME_ENTRY, entry.id)

        if (entry.deleted_at != null) {
            if (localId != null) {
                recordRepo.remove(localId)
                localRecordsByType.values.forEach { list -> list.removeAll { it.id == localId } }
                mappings.forget(ENTITY_TIME_ENTRY, entry.id)
                syncStateDao.remove(ENTITY_TIME_ENTRY, entry.id)
                onRecordMutated()
            } else {
                val parsed = entry.toParsed()
                val typeLocalId = entry.activity_id.takeIf { it.isNotEmpty() }?.let { mappings.localIdOf(ENTITY_ACTIVITY, it) }
                if (parsed != null && typeLocalId != null) {
                    val bucket = localRecordsByType[typeLocalId]
                    val unmappedDup = bucket?.firstOrNull { r ->
                        mappings.existingSyncId(ENTITY_TIME_ENTRY, r.id) == null &&
                            r.timeEnded > 0 &&
                            abs(r.timeStarted - parsed.timeStarted) <= DUPLICATE_WINDOW_MILLIS &&
                            abs(r.timeEnded - parsed.timeEnded) <= DUPLICATE_WINDOW_MILLIS
                    }
                    if (unmappedDup != null) {
                        Timber.i("Removing unmapped local duplicate %d matching tombstoned entry %s", unmappedDup.id, entry.id)
                        recordRepo.remove(unmappedDup.id)
                        bucket.removeAll { it.id == unmappedDup.id }
                        onRecordMutated()
                    }
                }
            }
            return false
        }

        if (localId == null) {
            // Unknown entry: created on the server or another device.
            val importedEnd = importEntry(entry, mappings, localRecordsByType)
            if (importedEnd != null) onRecordMutated()
            return importedEnd != null && importedEnd > nowMillis
        }

        val local = recordRepo.get(localId) ?: return false
        val syncId = mappings.existingSyncId(ENTITY_TIME_ENTRY, localId) ?: return false
        val typeSyncId = mappings.existingSyncId(ENTITY_ACTIVITY, local.typeId) ?: return false

        val parsed = entry.toParsed() ?: run {
            Timber.w("Skipping time entry %s: unparsable activity id or timestamps", entry.id)
            return false
        }
        if (parsed.timeEnded > 0 && (parsed.timeEnded - parsed.timeStarted) < MIN_RECORD_DURATION_MILLIS) {
            Timber.i("Removing local time entry %d: duration is < 60s from sync", localId)
            recordRepo.remove(localId)
            mappings.forget(ENTITY_TIME_ENTRY, entry.id)
            syncStateDao.remove(ENTITY_TIME_ENTRY, entry.id)
            onRecordMutated()
            return false
        }
        val serverTypeId = mappings.localIdOf(ENTITY_ACTIVITY, entry.activity_id)
            ?: run {
                Timber.w("Skipping time entry %s: unknown activity %s", entry.id, entry.activity_id)
                return false
            }
        val mirrorHash = mirror[deltaCalculator.key(ENTITY_TIME_ENTRY, syncId)]?.contentHash
        val localHash = deltaCalculator.contentHash(
            local.toPayloadContent(syncId, typeSyncId, tagsPayload(local.tags, mappings)),
        )
        // Apply the server version only if the local record did not change
        // since the last push; otherwise the local edit wins and is pushed again.
        if (mirrorHash == null || mirrorHash != localHash) return false
        val serverTags = localizeTags(parsed.tags, mappings)
        val serverHash = deltaCalculator.contentHash(
            parsed.toPayloadContent(syncId, entry.activity_id, parsed.tags),
        )
        if (serverHash == localHash) return false
        applyServerRecord(local, serverTypeId, parsed, serverTags)
        syncStateDao.updateHash(ENTITY_TIME_ENTRY, syncId, serverHash)
        onRecordMutated()
        return parsed.timeEnded > nowMillis
    }

    private suspend fun importEntry(
        entry: TimeEntryDto,
        mappings: IdMappings,
        localRecordsByType: MutableMap<Long, MutableList<Record>>,
    ): Long? {
        val typeLocalId = mappings.localIdOf(ENTITY_ACTIVITY, entry.activity_id)
        if (typeLocalId == null) {
            Timber.w("Cannot import time entry %s: unknown activity %s", entry.id, entry.activity_id)
            return null
        }
        val parsed = entry.toParsed() ?: run {
            Timber.w("Skipping time entry %s: unparsable activity id or timestamps", entry.id)
            return null
        }
        if (parsed.timeEnded > 0 && (parsed.timeEnded - parsed.timeStarted) < MIN_RECORD_DURATION_MILLIS) {
            Timber.i("Skipping import of time entry %s: duration is < 60s", entry.id)
            return null
        }
        val localTags = localizeTags(parsed.tags, mappings)
        val bucket = localRecordsByType.getOrPut(typeLocalId) { mutableListOf() }
        val unmappedMatch = if (parsed.timeEnded > 0) {
            bucket.firstOrNull { r ->
                mappings.existingSyncId(ENTITY_TIME_ENTRY, r.id) == null &&
                    r.timeEnded > 0 &&
                    abs(r.timeStarted - parsed.timeStarted) <= DUPLICATE_WINDOW_MILLIS &&
                    abs(r.timeEnded - parsed.timeEnded) <= DUPLICATE_WINDOW_MILLIS
            }
        } else {
            null
        }

        val localId = if (unmappedMatch != null) {
            Timber.i("Adopting existing local record %d for sync entry %s", unmappedMatch.id, entry.id)
            val resolvedComment = unmappedMatch.comment.ifBlank { parsed.comment }
            val resolvedTags = unmappedMatch.tags.ifEmpty { localTags }
            if (resolvedComment != unmappedMatch.comment || resolvedTags != unmappedMatch.tags) {
                recordRepo.update(
                    recordId = unmappedMatch.id,
                    typeId = typeLocalId,
                    comment = resolvedComment,
                    tags = resolvedTags,
                )
            }
            unmappedMatch.id
        } else {
            Timber.i("Importing time entry %s from sync", entry.id)
            val insertedId = recordRepo.add(
                Record(
                    id = 0, // Let the local database allocate an id.
                    typeId = typeLocalId,
                    timeStarted = parsed.timeStarted,
                    timeEnded = parsed.timeEnded,
                    comment = parsed.comment,
                    tags = localTags,
                ),
            )
            bucket.add(
                Record(
                    id = insertedId,
                    typeId = typeLocalId,
                    timeStarted = parsed.timeStarted,
                    timeEnded = parsed.timeEnded,
                    comment = parsed.comment,
                    tags = localTags,
                ),
            )
            insertedId
        }
        val allowMultitasking = prefsInteractor.getAllowMultitasking()
        val staleRunning = if (allowMultitasking) {
            listOfNotNull(runningRecordRepo.get(typeLocalId))
                .filter { it.timeStarted <= parsed.timeEnded }
        } else {
            runningRecordRepo.getAll().filter {
                (it.id == typeLocalId && it.timeStarted <= parsed.timeEnded) ||
                    (it.id != typeLocalId && it.timeStarted < parsed.timeEnded)
            }
        }
        staleRunning.forEach { localRunning ->
            Timber.i("Stopping stale local running timer %d because newer finished entry was imported from sync", localRunning.id)
            stopStaleLocalRunningTimer(localRunning.id, mappings)
        }
        mappings.remember(ENTITY_TIME_ENTRY, localId, entry.id)
        syncStateDao.insertAll(
            listOf(
                SyncStateDBO(
                    entityType = ENTITY_TIME_ENTRY,
                    entityId = entry.id,
                    contentHash = deltaCalculator.contentHash(
                        parsed.toPayloadContent(entry.id, entry.activity_id, parsed.tags),
                    ),
                    syncedAt = System.currentTimeMillis(),
                ),
            ),
        )
        return parsed.timeEnded
    }

    /**
     * Removes unmapped local duplicate records that match a mapped (server-authoritative)
     * record for the same activity and time span within [DUPLICATE_WINDOW_MILLIS].
     */
    private suspend fun deduplicateUnmappedLocalRecords(
        mappings: IdMappings,
        localRecordsByType: MutableMap<Long, MutableList<Record>>,
    ): Boolean {
        var removedAny = false
        for ((_, records) in localRecordsByType) {
            val mappedFinished = records.filter { r ->
                r.timeEnded > 0 && mappings.existingSyncId(ENTITY_TIME_ENTRY, r.id) != null
            }
            if (mappedFinished.isEmpty()) continue
            val toRemoveIds = mutableListOf<Long>()
            for (r in records) {
                if (r.timeEnded <= 0) continue
                if (mappings.existingSyncId(ENTITY_TIME_ENTRY, r.id) != null) continue
                val matchesMapped = mappedFinished.any { m ->
                    abs(m.timeStarted - r.timeStarted) <= DUPLICATE_WINDOW_MILLIS &&
                        abs(m.timeEnded - r.timeEnded) <= DUPLICATE_WINDOW_MILLIS
                }
                if (matchesMapped) {
                    Timber.i("Removing unmapped local duplicate record %d", r.id)
                    recordRepo.remove(r.id)
                    toRemoveIds.add(r.id)
                    removedAny = true
                }
            }
            if (toRemoveIds.isNotEmpty()) {
                val removeSet = toRemoveIds.toSet()
                records.removeAll { it.id in removeSet }
            }
        }
        return removedAny
    }

    private suspend fun applyServerRecord(
        local: Record,
        serverTypeId: Long,
        server: ParsedEntry,
        serverTags: List<RecordBase.Tag>,
    ) {
        if (serverTypeId != local.typeId || server.comment != local.comment || serverTags != local.tags) {
            recordRepo.update(
                recordId = local.id,
                typeId = serverTypeId,
                comment = server.comment,
                tags = serverTags,
            )
        }
        if (server.timeEnded != local.timeEnded) {
            recordRepo.updateTimeEnded(local.id, server.timeEnded)
        }
        if (server.timeStarted != local.timeStarted) {
            // The record repository cannot change a start time; keep the
            // local value and leave a trace in the conflict log.
            syncConflictDao.insert(
                SyncConflictDBO(
                    entityType = ENTITY_TIME_ENTRY,
                    entityId = "e${local.id}",
                    resolution = RESOLUTION_LOCAL_KEPT_START,
                    detail = "server start time was not applied",
                    createdAt = System.currentTimeMillis(),
                ),
            )
        }
    }

    private fun RecordType.toPayloadContent(
        syncId: String,
        categorySyncIds: List<String>,
        sortOrder: Int,
    ): Map<String, Any?> = mapOf(
        "id" to syncId,
        "name" to name,
        "icon" to icon,
        "color" to color.colorInt,
        "color_id" to color.colorId,
        "sort_order" to sortOrder,
        "archived" to hidden,
        // Stored in the server's free text category column as a json list.
        "category" to encodeStringList(categorySyncIds),
    )

    private fun Record.toPayloadContent(
        syncId: String,
        typeSyncId: String,
        tags: List<Map<String, Any?>>,
    ): Map<String, Any?> = entryPayloadContent(
        syncId = syncId,
        typeSyncId = typeSyncId,
        timeStarted = timeStarted,
        timeEnded = timeEnded,
        comment = comment,
        tags = tags,
    )

    private fun ParsedEntry.toPayloadContent(
        syncId: String,
        typeSyncId: String,
        tags: List<Map<String, Any?>>,
    ): Map<String, Any?> = entryPayloadContent(
        syncId = syncId,
        typeSyncId = typeSyncId,
        timeStarted = timeStarted,
        timeEnded = timeEnded,
        comment = comment,
        tags = tags,
    )

    /**
     * Running timers sync as time entries with a null end time. A deletion
     * means another device stopped the timer (that device also pushed the
     * finished entry, which arrives through the regular entry path); the
     * local running record is then removed without creating a record.
     */
    private suspend fun reconcileActiveRunningEntries(
        serverActiveRunning: List<TimeEntryDto>,
        mappings: IdMappings,
        pullStartMillis: Long,
        localRecordsByType: Map<Long, List<Record>>,
    ) {
        serverActiveRunning.forEach { entry ->
            applyServerRunningEntry(entry, mappings, localRecordsByType)
        }
        val allowMultitasking = prefsInteractor.getAllowMultitasking()
        val serverActiveIds = serverActiveRunning.map { it.id }.toSet()
        val maxServerStarted = serverActiveRunning
            .mapNotNull { parseEpochMilli(it.started_at) }
            .maxOrNull() ?: 0L

        runningRecordRepo.getAll().forEach { localRunning ->
            val syncId = mappings.existingSyncId(ENTITY_RUNNING_RECORD, localRunning.id)
            when {
                syncId != null &&
                    syncId !in serverActiveIds &&
                    localRunning.timeStarted < pullStartMillis - DUPLICATE_WINDOW_MILLIS -> {
                    Timber.i(
                        "Stopping local running timer %d (%s): not active in server snapshot",
                        localRunning.id,
                        syncId,
                    )
                    stopStaleLocalRunningTimer(localRunning.id, mappings)
                }
                syncId == null &&
                    !allowMultitasking &&
                    localRunning.timeStarted < pullStartMillis - DUPLICATE_WINDOW_MILLIS &&
                    maxServerStarted > localRunning.timeStarted -> {
                    Timber.i(
                        "Stopping stale unmapped local running timer %d: superseded by server active timer",
                        localRunning.id,
                    )
                    stopStaleLocalRunningTimer(localRunning.id, mappings)
                }
            }
        }
    }

    private suspend fun applyServerRunningEntry(
        entry: TimeEntryDto,
        mappings: IdMappings,
        localRecordsByType: Map<Long, List<Record>> = emptyMap(),
    ) {
        val localTypeId = mappings.localIdOf(ENTITY_RUNNING_RECORD, entry.id)

        if (entry.deleted_at != null) {
            val targetTypeId = localTypeId ?: run {
                val actId = entry.activity_id.takeIf { it.isNotEmpty() }?.let { mappings.localIdOf(ENTITY_ACTIVITY, it) }
                if (actId != null && runningRecordRepo.has(actId)) {
                    val localRunning = runningRecordRepo.get(actId)
                    val serverStart = parseEpochMilli(entry.started_at)
                    if (serverStart == null || (localRunning != null && Math.abs(serverStart - localRunning.timeStarted) < 5000L)) {
                        actId
                    } else {
                        null
                    }
                } else {
                    null
                }
            }
            if (targetTypeId != null) {
                if (runningRecordRepo.has(targetTypeId)) {
                    removeRunningRecordMediator.remove(typeId = targetTypeId)
                }
                mappings.forget(ENTITY_RUNNING_RECORD, entry.id)
                val existingSyncId = mappings.existingSyncId(ENTITY_RUNNING_RECORD, targetTypeId)
                if (existingSyncId != null) {
                    mappings.forget(ENTITY_RUNNING_RECORD, existingSyncId)
                    syncStateDao.remove(ENTITY_RUNNING_RECORD, existingSyncId)
                }
                syncStateDao.remove(ENTITY_RUNNING_RECORD, entry.id)
            }
            return
        }

        val timeStarted = parseEpochMilli(entry.started_at) ?: return
        val allowMultitasking = prefsInteractor.getAllowMultitasking()
        val nowMillis = System.currentTimeMillis()
        val graceStart = timeStarted + DUPLICATE_WINDOW_MILLIS
        val futureLimit = nowMillis + DUPLICATE_WINDOW_MILLIS
        if (!allowMultitasking &&
            localRecordsByType.values.any { list ->
                list.any { r ->
                    r.timeStarted > graceStart ||
                        (r.timeEnded > graceStart && r.timeEnded <= futureLimit)
                }
            }
        ) {
            Timber.i("Ignoring stale server running entry %s: newer local finished record exists", entry.id)
            return
        }

        if (localTypeId != null) {
            if (runningRecordRepo.has(localTypeId)) {
                val existingLocal = runningRecordRepo.get(localTypeId)
                val parsedTags = decodeTags(entry.tags)
                val localTags = localizeTags(parsedTags, mappings)
                if (existingLocal != null &&
                    (
                        abs(existingLocal.timeStarted - timeStarted) > 1_000L ||
                            existingLocal.comment != entry.comment ||
                            existingLocal.tags != localTags
                        )
                ) {
                    removeRunningRecordMediator.remove(typeId = localTypeId)
                    addRunningRecordMediator.addAfterChange(
                        typeId = localTypeId,
                        timeStarted = timeStarted,
                        comment = entry.comment,
                        tags = localTags,
                    )
                    syncStateDao.insertAll(
                        listOf(
                            SyncStateDBO(
                                entityType = ENTITY_RUNNING_RECORD,
                                entityId = entry.id,
                                contentHash = deltaCalculator.contentHash(
                                    runningPayloadContent(
                                        syncId = entry.id,
                                        typeSyncId = entry.activity_id,
                                        timeStarted = timeStarted,
                                        comment = entry.comment,
                                        tags = parsedTags,
                                    ),
                                ),
                                syncedAt = System.currentTimeMillis(),
                            ),
                        ),
                    )
                }
                return
            }
            // Mapped but not running locally: the local stop is newer than
            // the server state; the next push sends the tombstone.
            return
        }

        val typeLocalId = mappings.localIdOf(ENTITY_ACTIVITY, entry.activity_id)
            ?: run {
                Timber.w("Cannot import running record %s: unknown activity %s", entry.id, entry.activity_id)
                return
            }
        val parsedTags = decodeTags(entry.tags)
        val localTags = localizeTags(parsedTags, mappings)
        Timber.i("Importing running record %s from sync", entry.id)
        if (!allowMultitasking) {
            runningRecordRepo.getAll()
                .filter { it.id != typeLocalId }
                .forEach { stale ->
                    Timber.i("Removing stale local running timer %d before importing %s", stale.id, entry.id)
                    stopStaleLocalRunningTimer(stale.id, mappings)
                }
        }
        val existingSameType = runningRecordRepo.get(typeLocalId)
        if (existingSameType != null &&
            (
                abs(existingSameType.timeStarted - timeStarted) > 1_000L ||
                    existingSameType.comment != entry.comment ||
                    existingSameType.tags != localTags
                )
        ) {
            stopStaleLocalRunningTimer(typeLocalId, mappings)
        }
        // The timer may already run locally if a previous sync was
        // interrupted between starting it and writing the mapping; never
        // start it twice. Use addAfterChange so sync imports never trigger
        // AddRunningRecordMediator.processMultitasking (which would fabricate a
        // finished record using currentTime).
        if (!runningRecordRepo.has(typeLocalId)) {
            addRunningRecordMediator.addAfterChange(
                typeId = typeLocalId,
                timeStarted = timeStarted,
                comment = entry.comment,
                tags = localTags,
            )
        }
        mappings.remember(ENTITY_RUNNING_RECORD, typeLocalId, entry.id)
        syncStateDao.insertAll(
            listOf(
                SyncStateDBO(
                    entityType = ENTITY_RUNNING_RECORD,
                    entityId = entry.id,
                    contentHash = deltaCalculator.contentHash(
                        runningPayloadContent(
                            syncId = entry.id,
                            typeSyncId = entry.activity_id,
                            timeStarted = timeStarted,
                            comment = entry.comment,
                            tags = parsedTags,
                        ),
                    ),
                    syncedAt = System.currentTimeMillis(),
                ),
            ),
        )
    }

    private suspend fun stopStaleLocalRunningTimer(
        typeId: Long,
        mappings: IdMappings,
    ) {
        if (runningRecordRepo.has(typeId)) {
            removeRunningRecordMediator.remove(typeId = typeId)
        }
        val runningSyncId = mappings.existingSyncId(ENTITY_RUNNING_RECORD, typeId)
        if (runningSyncId != null) {
            mappings.forget(ENTITY_RUNNING_RECORD, runningSyncId)
            syncStateDao.remove(ENTITY_RUNNING_RECORD, runningSyncId)
        }
    }

    private fun entryPayloadContent(
        syncId: String,
        typeSyncId: String,
        timeStarted: Long,
        timeEnded: Long,
        comment: String,
        tags: List<Map<String, Any?>>,
    ): Map<String, Any?> = mapOf(
        "id" to syncId,
        "activity_id" to typeSyncId,
        "started_at" to format(timeStarted),
        "ended_at" to if (timeEnded > 0) format(timeEnded) else null,
        "duration_seconds" to ((timeEnded - timeStarted) / 1000).toInt(),
        "comment" to comment,
        // Stored in the server's free text tags column as a json list.
        "tags" to encodeTags(tags),
    )

    private fun runningPayloadContent(
        syncId: String,
        typeSyncId: String,
        timeStarted: Long,
        comment: String,
        tags: List<Map<String, Any?>>,
    ): Map<String, Any?> = mapOf(
        "id" to syncId,
        "activity_id" to typeSyncId,
        "started_at" to format(timeStarted),
        "ended_at" to null,
        "duration_seconds" to 0,
        "comment" to comment,
        // Stored in the server's free text tags column as a json list.
        "tags" to encodeTags(tags),
    )

    private fun categoryPayloadContent(
        syncId: String,
        name: String,
        color: String,
        colorId: Int,
        note: String,
        sortOrder: Int,
    ): Map<String, Any?> = mapOf(
        "id" to syncId,
        "name" to name,
        "color" to color,
        "color_id" to colorId,
        "note" to note,
        "sort_order" to sortOrder,
    )

    private fun timetableEventPayloadContent(
        syncId: String,
        event: TimetableEvent,
        activitySyncId: String?,
    ): Map<String, Any?> = mapOf(
        "id" to syncId,
        "name" to event.name,
        "day_of_week" to event.dayOfWeek.toDouble(),
        "start_time" to event.startTime.toDouble(),
        "end_time" to event.endTime.toDouble(),
        "room" to event.room,
        "type" to event.type.ordinal.toDouble(),
        "comment" to event.comment,
        "activity_sync_id" to activitySyncId,
    )

    private fun timetableOverridePayloadContent(
        syncId: String,
        override: TimetableEventOverride,
        eventSyncId: String,
    ): Map<String, Any?> = mapOf(
        "id" to syncId,
        "date" to override.date,
        "event_sync_id" to eventSyncId,
        "room" to override.room,
        "start_time" to override.startTime.toDouble(),
        "end_time" to override.endTime.toDouble(),
        "cancelled" to override.cancelled,
        "note" to override.note,
    )

    private fun timetableDayPayloadContent(
        syncId: String,
        day: TimetableDay,
    ): Map<String, Any?> = mapOf(
        "id" to syncId,
        "date" to day.date,
        "free_day" to day.freeDay,
        "note" to day.note,
    )

    private fun timetableTodoPayloadContent(
        syncId: String,
        todo: TimetableTodo,
        eventSyncId: String?,
        activitySyncId: String?,
    ): Map<String, Any?> = mapOf(
        "id" to syncId,
        "event_sync_id" to eventSyncId,
        "activity_sync_id" to activitySyncId,
        "date" to todo.date,
        "text" to todo.text,
        "done" to todo.done,
        "type" to todo.type.ordinal.toDouble(),
        "priority" to todo.priority.toDouble(),
        "notes" to todo.notes,
    )

    private fun subjectGoalPayloadContent(
        syncId: String,
        goal: SubjectGoal,
        activitySyncId: String,
    ): Map<String, Any?> = mapOf(
        "id" to syncId,
        "activity_sync_id" to activitySyncId,
        "target_seconds" to goal.targetSeconds.toDouble(),
        "ects" to goal.ects,
    )

    private fun tagPayloadContent(
        syncId: String,
        name: String,
        icon: String,
        color: String,
        colorId: Int,
        iconColorSourceActivitySyncId: String?,
        note: String,
        archived: Boolean,
        valueType: String,
        valueSuffix: String,
        sortOrder: Int,
        activitySyncIds: List<String> = emptyList(),
        defaultActivitySyncIds: List<String> = emptyList(),
    ): Map<String, Any?> = mapOf(
        "id" to syncId,
        "name" to name,
        "icon" to icon,
        "color" to color,
        "color_id" to colorId,
        "icon_color_source_activity_sync_id" to iconColorSourceActivitySyncId,
        "note" to note,
        "archived" to archived,
        "value_type" to valueType,
        "value_suffix" to valueSuffix,
        "sort_order" to sortOrder,
        "activity_ids" to activitySyncIds,
        "default_activity_ids" to defaultActivitySyncIds,
    )

    /**
     * Tag list for payloads: one entry per tag with its sync id and the
     * optional numeric value, sorted by sync id for stable hashes.
     */
    private suspend fun tagsPayload(
        tags: List<RecordBase.Tag>,
        mappings: IdMappings,
    ): List<Map<String, Any?>> {
        return tags.mapNotNull { tag ->
            mappings.syncIdOf(ENTITY_RECORD_TAG, tag.tagId).let { syncId ->
                mapOf("id" to syncId, "value" to tag.numericValue)
            }
        }.sortedBy { it["id"] as String }
    }

    private fun localizeTags(
        tags: List<Map<String, Any?>>,
        mappings: IdMappings,
    ): List<RecordBase.Tag> {
        return tags.mapNotNull { tag ->
            val syncId = tag["id"] as? String ?: return@mapNotNull null
            val localId = mappings.localIdOf(ENTITY_RECORD_TAG, syncId) ?: return@mapNotNull null
            RecordBase.Tag(
                tagId = localId,
                numericValue = (tag["value"] as? Double),
            )
        }
    }

    private fun TimeEntryDto.toParsed(): ParsedEntry? {
        if (activity_id.isEmpty()) return null
        val timeStarted = parseEpochMilli(started_at) ?: return null
        val timeEnded = ended_at?.let { parseEpochMilli(it) ?: return null } ?: 0L
        return ParsedEntry(
            timeStarted = timeStarted,
            timeEnded = timeEnded,
            comment = comment,
            tags = decodeTags(tags),
        )
    }

    private fun encodeTags(tags: List<Map<String, Any?>>): String {
        return tagListAdapter.toJson(tags)
    }

    private fun decodeTags(json: String): List<Map<String, Any?>> {
        if (json.isEmpty()) return emptyList()
        return runCatching { tagListAdapter.fromJson(json) }.getOrNull() ?: emptyList()
    }

    private fun encodeStringList(values: List<String>): String {
        return stringListAdapter.toJson(values)
    }

    private fun decodeStringList(json: String): List<String> {
        if (json.isEmpty()) return emptyList()
        return runCatching { stringListAdapter.fromJson(json) }.getOrNull() ?: emptyList()
    }

    private fun parseEpochMilli(iso: String): Long? = runCatching {
        // The server sends timestamps with an explicit offset (+00:00)
        // while the app pushes Instant.toString with Z; accept both.
        OffsetDateTime.parse(iso).toInstant().toEpochMilli()
    }.recoverCatching {
        Instant.parse(iso).toEpochMilli()
    }.getOrNull()

    internal fun evaluateCompatibility(compat: ClientCompatibilityDto?): Boolean {
        if (compat == null) return false
        val localCode = clientVersionProvider.versionCode
        val required = compat.update_required ||
            SYNC_PROTOCOL_VERSION < compat.min_sync_protocol_version ||
            (compat.min_android_version_code > 0 && localCode > 0 && localCode < compat.min_android_version_code)
        val outdated = required ||
            compat.client_outdated ||
            (compat.latest_android_version_code > 0 && localCode > 0 && localCode < compat.latest_android_version_code)

        _updateNotice.value = if (outdated) {
            SyncUpdateNotice(
                latestVersionName = compat.latest_android_version_name,
                latestVersionCode = compat.latest_android_version_code,
                updateUrl = compat.update_url,
                updateRequired = required,
                message = compat.message,
            )
        } else {
            null
        }
        return required
    }

    private suspend fun loadMappings(): IdMappings {
        val mappings = IdMappings()
        syncIdMapDao.getAll().forEach { row ->
            mappings.byLocal[row.entityType to row.localId] = row.syncId
            mappings.bySync[row.entityType to row.syncId] = row.localId
        }
        return mappings
    }

    private inner class IdMappings : SyncIdLookup {
        val byLocal = mutableMapOf<Pair<String, Long>, String>()
        val bySync = mutableMapOf<Pair<String, String>, Long>()

        suspend fun syncIdOf(entityType: String, localId: Long): String {
            return existingSyncId(entityType, localId) ?: UUID.randomUUID().toString().also { syncId ->
                remember(entityType, localId, syncId)
            }
        }

        override fun existingSyncId(entityType: String, localId: Long): String? = byLocal[entityType to localId]

        override fun localIdOf(entityType: String, syncId: String): Long? = bySync[entityType to syncId]

        suspend fun remember(entityType: String, localId: Long, syncId: String) {
            syncIdMapDao.insert(
                SyncIdMapDBO(
                    entityType = entityType,
                    localId = localId,
                    syncId = syncId,
                ),
            )
            byLocal[entityType to localId] = syncId
            bySync[entityType to syncId] = localId
        }

        suspend fun forget(entityType: String, syncId: String) {
            syncIdMapDao.removeBySyncId(entityType, syncId)
            bySync.remove(entityType to syncId)?.let { localId ->
                byLocal.remove(entityType to localId)
            }
        }
    }

    private data class ParsedEntry(
        val timeStarted: Long,
        val timeEnded: Long,
        val comment: String,
        val tags: List<Map<String, Any?>> = emptyList(),
    )

    companion object {
        private const val PUSH_BATCH = 200
        private const val ENTITY_ACTIVITY = "activity"
        private const val ENTITY_TIME_ENTRY = "time_entry"
        private const val ENTITY_RUNNING_RECORD = "running_record"
        private const val ENTITY_CATEGORY = "category"
        private const val ENTITY_RECORD_TAG = "record_tag"
        private const val ENTITY_TIMETABLE_EVENT = "timetable_event"
        private const val ENTITY_TIMETABLE_OVERRIDE = "timetable_override"
        private const val ENTITY_TIMETABLE_DAY = "timetable_day"
        private const val ENTITY_TIMETABLE_TODO = "timetable_todo"
        private const val ENTITY_SUBJECT_GOAL = "subject_goal"
        private const val ENTITY_APP_SETTINGS = "app_settings"
        private const val ENTITY_APP_CONFIG_EXTRAS = "app_config_extras"
        private const val SINGLETON_CONFIG_ID = AppConfigSyncMapper.SINGLETON_ID
        private const val CONFLICT_UNKNOWN_TYPE = "unknown_type"
        private const val CONFLICT_TOMBSTONE_KEPT = "tombstone_kept"
        private const val CONFLICT_STALE_RUNNING_IGNORED = "stale_running_ignored"
        private const val RESOLUTION_LOCAL_KEPT_NAME = "local_kept_name"
        private const val RESOLUTION_LOCAL_KEPT_START = "local_kept_start_time"
        private const val MIN_RECORD_DURATION_MILLIS = 60_000L
        private const val DUPLICATE_WINDOW_MILLIS = 5_000L
        const val SYNC_PROTOCOL_VERSION = 2

        private fun nowIso(): String = DateTimeFormatter.ISO_INSTANT.format(Instant.now())
        private fun format(epochMilli: Long): String =
            DateTimeFormatter.ISO_INSTANT.format(Instant.ofEpochMilli(epochMilli))
    }
}
