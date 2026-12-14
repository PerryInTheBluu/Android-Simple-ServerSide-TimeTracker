package com.example.util.simpletimetracker.audio

import android.content.Context
import android.content.Intent
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.media.audiofx.DynamicsProcessing
import android.os.Build
import android.os.Handler
import android.os.Looper
import androidx.annotation.RequiresApi
import androidx.core.content.ContextCompat
import com.example.util.simpletimetracker.domain.audio.interactor.StudyAudioAttenuationInteractor
import com.example.util.simpletimetracker.domain.audio.interactor.StudyAudioAttenuationInteractor.ToggleResult
import com.example.util.simpletimetracker.domain.prefs.interactor.PrefsInteractor
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import timber.log.Timber
import javax.inject.Inject
import javax.inject.Singleton
import kotlin.coroutines.coroutineContext
import kotlin.math.abs

/**
 * Applies a configurable global DynamicsProcessing input gain on session 0,
 * toggled manually from the Uni tab with smooth fade-in / fade-out transitions.
 */
@Singleton
class BluetoothStudyAudioController @Inject constructor(
    @ApplicationContext private val context: Context,
    private val prefsInteractor: PrefsInteractor,
) : StudyAudioAttenuationInteractor {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val mutex = Mutex()

    private val audioManager: AudioManager? by lazy {
        context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
    }

    private val _isActive = MutableStateFlow(false)
    override val isActive: StateFlow<Boolean> = _isActive.asStateFlow()

    private var dynamicsProcessing: DynamicsProcessing? = null
    private var currentGainDb: Float = 0f
    private var fadeJob: Job? = null
    private var activeBluetoothSignature: Set<Int> = emptySet()
    private var callbackRegistered = false
    private var deviceCallback: AudioDeviceCallback? = null

    override fun startMonitoring() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && !callbackRegistered) {
            registerAudioCallback()
        }
    }

    override suspend fun toggle(): ToggleResult {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) {
            return ToggleResult.UNSUPPORTED_ANDROID_VERSION
        }

        return mutex.withLock {
            val gainDb = StudyAudioAttenuationEvaluator.clampGainDb(
                prefsInteractor.getStudyAudioGainDb(),
            )
            val fadeMs = StudyAudioAttenuationEvaluator.clampFadeDurationSec(
                prefsInteractor.getStudyAudioFadeDurationSec(),
            ) * 1000L

            if (_isActive.value) {
                _isActive.value = false
                startFadeLocked(
                    startDb = currentGainDb,
                    targetDb = 0f,
                    referenceDb = gainDb.toFloat(),
                    configuredDurationMs = fadeMs,
                    releaseOnComplete = true,
                )
                ToggleResult.DISABLED
            } else {
                val bluetoothOnly = prefsInteractor.getStudyAudioBluetoothOnly()
                val btSignature = connectedBluetoothOutputIds()
                if (!StudyAudioAttenuationEvaluator.canActivate(
                        featureEnabled = true,
                        bluetoothOnly = bluetoothOnly,
                        isBluetoothAudioConnected = btSignature.isNotEmpty(),
                    )
                ) {
                    return@withLock ToggleResult.BLOCKED_NO_BLUETOOTH
                }

                _isActive.value = true
                activeBluetoothSignature = btSignature
                startForegroundServiceSafely(gainDb)
                ensureEffectLocked(initialDb = currentGainDb)
                startFadeLocked(
                    startDb = currentGainDb,
                    targetDb = gainDb.toFloat(),
                    referenceDb = gainDb.toFloat(),
                    configuredDurationMs = fadeMs,
                    releaseOnComplete = false,
                )
                ToggleResult.ENABLED
            }
        }
    }

    override suspend fun refresh() = mutex.withLock {
        if (!_isActive.value) return@withLock

        val featureEnabled = runCatching {
            prefsInteractor.getStudyBtAudioAttenuationEnabled()
        }.getOrDefault(false)
        val bluetoothOnly = runCatching {
            prefsInteractor.getStudyAudioBluetoothOnly()
        }.getOrDefault(true)
        val gainDb = StudyAudioAttenuationEvaluator.clampGainDb(
            runCatching {
                prefsInteractor.getStudyAudioGainDb()
            }.getOrDefault(StudyAudioAttenuationEvaluator.DEFAULT_GAIN_DB),
        )
        val fadeMs = StudyAudioAttenuationEvaluator.clampFadeDurationSec(
            runCatching {
                prefsInteractor.getStudyAudioFadeDurationSec()
            }.getOrDefault(StudyAudioAttenuationEvaluator.DEFAULT_FADE_DURATION_SEC),
        ) * 1000L
        val btSignature = connectedBluetoothOutputIds()

        if (!featureEnabled) {
            _isActive.value = false
            startFadeLocked(
                startDb = currentGainDb,
                targetDb = 0f,
                referenceDb = gainDb.toFloat(),
                configuredDurationMs = fadeMs,
                releaseOnComplete = true,
            )
            return@withLock
        }

        if (bluetoothOnly && btSignature.isEmpty()) {
            // Instant release on Bluetooth disconnect so phone speakers are never attenuated.
            fadeJob?.cancel()
            fadeJob = null
            _isActive.value = false
            releaseEffectAndStopServiceLocked()
            return@withLock
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            val existing = dynamicsProcessing
            val needsRebuild = existing == null ||
                (bluetoothOnly && btSignature != activeBluetoothSignature) ||
                !runCatching { existing.hasControl() && existing.enabled }.getOrDefault(false)

            if (needsRebuild) {
                releaseEffectOnlyLocked()
                ensureEffectLocked(initialDb = currentGainDb)
            }
        }

        activeBluetoothSignature = btSignature
        startForegroundServiceSafely(gainDb)

        if (abs(currentGainDb - gainDb.toFloat()) >= 0.05f) {
            startFadeLocked(
                startDb = currentGainDb,
                targetDb = gainDb.toFloat(),
                referenceDb = gainDb.toFloat(),
                configuredDurationMs = fadeMs,
                releaseOnComplete = false,
            )
        }
    }

    @RequiresApi(Build.VERSION_CODES.M)
    private fun registerAudioCallback() {
        val manager = audioManager ?: return
        val callback = object : AudioDeviceCallback() {
            override fun onAudioDevicesAdded(addedDevices: Array<out AudioDeviceInfo>?) {
                scope.launch { refresh() }
            }

            override fun onAudioDevicesRemoved(removedDevices: Array<out AudioDeviceInfo>?) {
                scope.launch { refresh() }
            }
        }
        deviceCallback = callback
        callbackRegistered = true
        runCatching {
            manager.registerAudioDeviceCallback(callback, Handler(Looper.getMainLooper()))
        }.onFailure {
            callbackRegistered = false
            Timber.w(it, "Failed to register AudioDeviceCallback")
        }
    }

    private fun connectedBluetoothOutputIds(): Set<Int> {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return emptySet()
        val manager = audioManager ?: return emptySet()
        return runCatching {
            manager.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
                .filter { StudyAudioAttenuationEvaluator.isBluetoothAudioDeviceType(it.type) }
                .map { it.id }
                .toSet()
        }.getOrDefault(emptySet())
    }

    private fun startFadeLocked(
        startDb: Float,
        targetDb: Float,
        referenceDb: Float,
        configuredDurationMs: Long,
        releaseOnComplete: Boolean,
    ) {
        fadeJob?.cancel()
        fadeJob = null

        val durationMs = StudyAudioAttenuationEvaluator.computeFadeDurationMs(
            startDb = startDb,
            endDb = targetDb,
            maxReferenceDb = referenceDb,
            configuredDurationMs = configuredDurationMs,
        )

        if (durationMs <= 0L) {
            setGainLocked(targetDb)
            if (releaseOnComplete && !_isActive.value) {
                releaseEffectAndStopServiceLocked()
            }
            return
        }

        fadeJob = scope.launch {
            val steps = (durationMs / StudyAudioAttenuationEvaluator.FADE_STEP_MS)
                .toInt()
                .coerceAtLeast(1)
            val stepDelayMs = durationMs / steps

            for (step in 1..steps) {
                delay(stepDelayMs)
                val nextDb = StudyAudioAttenuationEvaluator.interpolateGainDb(
                    startDb = startDb,
                    endDb = targetDb,
                    fraction = step.toFloat() / steps.toFloat(),
                )
                var cancelled = false
                mutex.withLock {
                    if (!coroutineContext.isActive) {
                        cancelled = true
                        return@withLock
                    }
                    setGainLocked(nextDb)
                }
                if (cancelled) return@launch
            }

            mutex.withLock {
                if (!coroutineContext.isActive) return@withLock
                setGainLocked(targetDb)
                if (releaseOnComplete && !_isActive.value) {
                    releaseEffectAndStopServiceLocked()
                }
                fadeJob = null
            }
        }
    }

    private fun ensureEffectLocked(initialDb: Float) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) return
        val existing = dynamicsProcessing
        if (existing != null && runCatching { existing.hasControl() && existing.enabled }.getOrDefault(false)) {
            return
        }
        releaseEffectOnlyLocked()
        applyDynamicsProcessingLocked(initialDb)
    }

    @RequiresApi(Build.VERSION_CODES.P)
    private fun applyDynamicsProcessingLocked(initialDb: Float) {
        runCatching {
            val config = DynamicsProcessing.Config.Builder(
                DynamicsProcessing.VARIANT_FAVOR_FREQUENCY_RESOLUTION,
                CHANNEL_COUNT,
                false,
                0,
                false,
                0,
                false,
                0,
                false,
            ).apply {
                setInputGainAllChannelsTo(initialDb)
            }.build()

            val effect = DynamicsProcessing(EFFECT_PRIORITY, GLOBAL_OUTPUT_SESSION_ID, config).apply {
                setInputGainAllChannelsTo(initialDb)
                enabled = true
            }
            dynamicsProcessing = effect
            currentGainDb = initialDb
        }.onFailure {
            Timber.w(it, "Failed to initialize DynamicsProcessing for study attenuation")
        }
    }

    private fun setGainLocked(gainDb: Float) {
        currentGainDb = gainDb
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) return
        val effect = dynamicsProcessing ?: return
        runCatching {
            effect.setInputGainAllChannelsTo(gainDb)
        }.onFailure {
            Timber.w(it, "Failed to update DynamicsProcessing gain to %.1f dB", gainDb)
        }
    }

    private fun releaseEffectOnlyLocked() {
        val current = dynamicsProcessing ?: return
        dynamicsProcessing = null
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            runCatching {
                current.enabled = false
                current.release()
            }.onFailure {
                Timber.w(it, "Failed to release DynamicsProcessing")
            }
        }
    }

    private fun releaseEffectAndStopServiceLocked() {
        releaseEffectOnlyLocked()
        currentGainDb = 0f
        activeBluetoothSignature = emptySet()
        runCatching {
            context.stopService(Intent(context, BluetoothStudyAudioService::class.java))
        }.onFailure {
            Timber.w(it, "Failed to stop BluetoothStudyAudioService")
        }
    }

    private fun startForegroundServiceSafely(gainDb: Int) {
        val intent = Intent(context, BluetoothStudyAudioService::class.java).apply {
            putExtra(BluetoothStudyAudioService.EXTRA_GAIN_DB, gainDb)
        }
        runCatching {
            ContextCompat.startForegroundService(context, intent)
        }.onFailure {
            Timber.w(it, "Could not start BluetoothStudyAudioService from current app state")
        }
    }

    companion object {
        private const val GLOBAL_OUTPUT_SESSION_ID = 0
        private const val EFFECT_PRIORITY = 100
        private const val CHANNEL_COUNT = 2
    }
}
