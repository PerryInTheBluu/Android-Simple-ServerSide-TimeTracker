package com.example.util.simpletimetracker.data_sync.engine

import com.example.util.simpletimetracker.data_sync.api.ClientCompatibilityDto
import com.example.util.simpletimetracker.data_sync.api.ClientVersionProvider
import com.example.util.simpletimetracker.data_sync.api.SyncApi
import com.example.util.simpletimetracker.data_sync.db.SyncConflictDao
import com.example.util.simpletimetracker.data_sync.db.SyncIdMapDao
import com.example.util.simpletimetracker.data_sync.db.SyncStateDao
import com.example.util.simpletimetracker.data_sync.keystore.SyncCredentialStore
import com.example.util.simpletimetracker.domain.category.repo.CategoryRepo
import com.example.util.simpletimetracker.domain.category.repo.RecordTypeCategoryRepo
import com.example.util.simpletimetracker.domain.notifications.interactor.UpdateExternalViewsInteractor
import com.example.util.simpletimetracker.domain.prefs.interactor.PrefsInteractor
import com.example.util.simpletimetracker.domain.record.interactor.AddRunningRecordMediator
import com.example.util.simpletimetracker.domain.record.interactor.RemoveRunningRecordMediator
import com.example.util.simpletimetracker.domain.record.repo.RecordRepo
import com.example.util.simpletimetracker.domain.record.repo.RunningRecordRepo
import com.example.util.simpletimetracker.domain.recordTag.repo.RecordTagRepo
import com.example.util.simpletimetracker.domain.recordTag.repo.RecordTypeToDefaultTagRepo
import com.example.util.simpletimetracker.domain.recordTag.repo.RecordTypeToTagRepo
import com.example.util.simpletimetracker.domain.recordType.interactor.SortCardsInteractor
import com.example.util.simpletimetracker.domain.recordType.repo.RecordTypeRepo
import com.example.util.simpletimetracker.domain.timetable.repo.SubjectGoalRepo
import com.example.util.simpletimetracker.domain.timetable.repo.TimetableRepo
import com.squareup.moshi.Moshi
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.mockito.kotlin.mock
import javax.inject.Provider

class ClientCompatibilityTest {

    private fun createEngine(versionCode: Int): SyncEngine {
        val versionProvider = object : ClientVersionProvider {
            override val versionCode: Int = versionCode
            override val versionName: String = "1.62.5"
        }
        return SyncEngine(
            syncApi = mock<SyncApi>(),
            credentialStore = mock<SyncCredentialStore>(),
            recordTypeRepo = mock<RecordTypeRepo>(),
            recordRepo = mock<RecordRepo>(),
            runningRecordRepo = mock<RunningRecordRepo>(),
            categoryRepo = mock<CategoryRepo>(),
            recordTypeCategoryRepo = mock<RecordTypeCategoryRepo>(),
            recordTagRepo = mock<RecordTagRepo>(),
            recordTypeToTagRepo = mock<RecordTypeToTagRepo>(),
            recordTypeToDefaultTagRepo = mock<RecordTypeToDefaultTagRepo>(),
            timetableRepo = mock<TimetableRepo>(),
            subjectGoalRepo = mock<SubjectGoalRepo>(),
            appConfigSyncMapper = mock<AppConfigSyncMapper>(),
            externalViewsInteractorProvider = Provider { mock<UpdateExternalViewsInteractor>() },
            addRunningRecordMediator = mock<AddRunningRecordMediator>(),
            removeRunningRecordMediator = mock<RemoveRunningRecordMediator>(),
            prefsInteractor = mock<PrefsInteractor>(),
            sortCardsInteractor = mock<SortCardsInteractor>(),
            syncStateDao = mock<SyncStateDao>(),
            syncIdMapDao = mock<SyncIdMapDao>(),
            syncConflictDao = mock<SyncConflictDao>(),
            deltaCalculator = SyncDeltaCalculator(),
            moshi = Moshi.Builder().build(),
            clientVersionProvider = versionProvider,
        )
    }

    @Test
    fun `evaluateCompatibility sets optional notice when newer version exists`() {
        val engine = createEngine(versionCode = 161)

        val blocked = engine.evaluateCompatibility(
            ClientCompatibilityDto(
                sync_protocol_version = 2,
                min_sync_protocol_version = 1,
                min_android_version_code = 0,
                latest_android_version_code = 165,
                latest_android_version_name = "1.62.7",
                update_url = "https://updates.ts.piusdischinger.com/android/timetracker/",
                client_outdated = true,
                update_required = false,
            ),
        )

        assertFalse(blocked)
        val notice = engine.updateNotice.value
        assertNotNull(notice)
        assertFalse(notice!!.updateRequired)
        assertEquals("1.62.7", notice.latestVersionName)
        assertEquals(165, notice.latestVersionCode)
    }

    @Test
    fun `evaluateCompatibility flags required update and clears when up to date`() {
        val outdatedEngine = createEngine(versionCode = 150)

        val blocked = outdatedEngine.evaluateCompatibility(
            ClientCompatibilityDto(
                sync_protocol_version = 3,
                min_sync_protocol_version = 3,
                min_android_version_code = 165,
                latest_android_version_code = 165,
                latest_android_version_name = "1.62.7",
                update_url = "https://updates.ts.piusdischinger.com/android/timetracker/",
                client_outdated = true,
                update_required = true,
                message = "Sync benötigt App-Update (1.62.7)",
            ),
        )

        assertTrue(blocked)
        assertTrue(outdatedEngine.updateNotice.value!!.updateRequired)

        val currentEngine = createEngine(versionCode = 165)
        val cleared = currentEngine.evaluateCompatibility(
            ClientCompatibilityDto(
                sync_protocol_version = 2,
                min_sync_protocol_version = 1,
                min_android_version_code = 150,
                latest_android_version_code = 165,
                latest_android_version_name = "1.62.7",
                update_url = "https://updates.ts.piusdischinger.com/android/timetracker/",
                client_outdated = false,
                update_required = false,
            ),
        )

        assertFalse(cleared)
        assertNull(currentEngine.updateNotice.value)
    }
}
