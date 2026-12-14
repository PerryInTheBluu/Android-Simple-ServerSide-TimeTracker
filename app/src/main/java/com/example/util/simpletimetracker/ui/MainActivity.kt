package com.example.util.simpletimetracker.ui

import android.content.Intent
import android.net.Uri
import android.view.LayoutInflater
import androidx.activity.viewModels
import com.example.util.simpletimetracker.core.base.BaseActivity
import com.example.util.simpletimetracker.core.manager.ThemeManager
import com.example.util.simpletimetracker.core.provider.ContextProvider
import com.example.util.simpletimetracker.data_sync.engine.SyncUpdateNotice
import com.example.util.simpletimetracker.feature_views.extension.visible
import com.example.util.simpletimetracker.navigation.Router
import com.example.util.simpletimetracker.navigation.RouterProvider
import com.example.util.simpletimetracker.navigation.params.notification.SnackBarParams
import com.example.util.simpletimetracker.resources.R as resourcesR
import dagger.hilt.android.AndroidEntryPoint
import javax.inject.Inject
import com.example.util.simpletimetracker.databinding.MainActivityBinding as Binding

@AndroidEntryPoint
class MainActivity : BaseActivity<Binding>(), RouterProvider {

    override val inflater: (LayoutInflater) -> Binding = Binding::inflate

    @Inject
    override lateinit var themeManager: ThemeManager

    @Inject
    override lateinit var contextProvider: ContextProvider

    @Inject
    override lateinit var router: Router

    private val viewModel: MainActivityViewModel by viewModels()

    override fun onResume() {
        super.onResume()
        router.bind(this)
        viewModel.onVisible()
    }

    override fun initUi() {
        router.bind(this)
        router.onCreate(this)
    }

    override fun initViewModel() = with(viewModel) {
        progressVisibility.observe { binding.mainProgress.visible = it }
        updateNoticeEvent.observe(::showUpdateNotice)
    }

    private fun showUpdateNotice(notice: SyncUpdateNotice) {
        val message = when {
            notice.updateRequired && notice.latestVersionName.isNotBlank() ->
                getString(resourcesR.string.settings_sync_update_required_banner, notice.latestVersionName)
            notice.updateRequired ->
                notice.message.ifBlank { getString(resourcesR.string.settings_sync_update_required_banner_generic) }
            notice.latestVersionName.isNotBlank() ->
                getString(resourcesR.string.settings_sync_update_available, notice.latestVersionName)
            else ->
                getString(resourcesR.string.settings_sync_update_required_banner_generic)
        }
        router.show(
            SnackBarParams(
                message = message,
                duration = if (notice.updateRequired) {
                    SnackBarParams.Duration.Indefinite
                } else {
                    SnackBarParams.Duration.Long
                },
                actionText = getString(resourcesR.string.settings_sync_update_action),
                actionListener = { launchObtainiumOrUpdatePage(notice.updateUrl) },
            ),
        )
    }

    private fun launchObtainiumOrUpdatePage(updateUrl: String) {
        val targetUrl = updateUrl.ifBlank { DEFAULT_UPDATE_URL }
        val intent = packageManager.getLaunchIntentForPackage(OBTAINIUM_PACKAGE)
            ?: packageManager.getLaunchIntentForPackage(OBTAINIUM_FDROID_PACKAGE)
            ?: Intent(Intent.ACTION_VIEW, Uri.parse(targetUrl))
        runCatching { startActivity(intent) }
    }

    companion object {
        private const val OBTAINIUM_PACKAGE = "dev.imranr.obtainium"
        private const val OBTAINIUM_FDROID_PACKAGE = "dev.imranr.obtainium.fdroid"
        private const val DEFAULT_UPDATE_URL = "https://updates.ts.piusdischinger.com/android/timetracker/"
    }
}
