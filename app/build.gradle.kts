import com.example.util.simpletimetracker.Base
import com.example.util.simpletimetracker.applyAndroidLibrary
import com.malinskiy.marathon.config.vendor.android.ScreenRecordConfiguration
import com.malinskiy.marathon.config.vendor.android.ScreenshotConfiguration
import com.malinskiy.marathon.config.vendor.android.VideoConfiguration
import java.util.Properties

val versionProps = Properties().apply {
    rootProject.file("version.properties").inputStream().use { load(it) }
}
val appVersionCode = versionProps.getProperty("versionCode").trim().toInt()
val appVersionName = versionProps.getProperty("versionName").trim()

plugins {
    alias(libs.plugins.gradleApplication)
    alias(libs.plugins.kotlin)
    alias(libs.plugins.ksp)
    alias(libs.plugins.hilt)
    alias(libs.plugins.marathon)
}

applyAndroidLibrary()

fun signingProp(vararg keys: String): String? {
    for (key in keys) {
        val fromGradle = (project.findProperty(key) as? String)?.trim()
        if (!fromGradle.isNullOrEmpty()) return fromGradle
        val fromEnv = System.getenv(key)?.trim()
        if (!fromEnv.isNullOrEmpty()) return fromEnv
    }
    return null
}

val releaseStorePath = signingProp("TIMETRACKER_RELEASE_STORE_FILE", "ANDROID_RELEASE_STORE_FILE")
    ?.let { raw -> if (raw.startsWith("~/")) System.getProperty("user.home") + raw.substring(1) else raw }
val releaseStoreFileObj = releaseStorePath?.let(::file)?.takeIf { it.isFile }
val releaseStorePassword = signingProp("TIMETRACKER_RELEASE_STORE_PASSWORD", "ANDROID_RELEASE_STORE_PASSWORD")
val releaseKeyAlias = signingProp("TIMETRACKER_RELEASE_KEY_ALIAS", "ANDROID_RELEASE_KEY_ALIAS")
val releaseKeyPassword = signingProp("TIMETRACKER_RELEASE_KEY_PASSWORD", "ANDROID_RELEASE_KEY_PASSWORD")
val hasReleaseSigning = releaseStoreFileObj != null &&
    !releaseStorePassword.isNullOrEmpty() &&
    !releaseKeyAlias.isNullOrEmpty() &&
    !releaseKeyPassword.isNullOrEmpty()

android {
    namespace = Base.namespace

    defaultConfig {
        applicationId = Base.applicationId
        versionCode = appVersionCode
        versionName = appVersionName

        testInstrumentationRunner = "com.example.util.simpletimetracker.utils.CustomTestRunner"

        buildConfigField("String", "WEAR_API_VERSION", "\"${Base.wearApiVersion}\"")
    }

    if (hasReleaseSigning) {
        signingConfigs {
            create("release") {
                storeFile = releaseStoreFileObj
                storePassword = releaseStorePassword
                keyAlias = releaseKeyAlias
                keyPassword = releaseKeyPassword
            }
        }
    }

    buildTypes {
        debug {
            applicationIdSuffix = ".dev"
            isMinifyEnabled = false
            isCrunchPngs = false
            proguardFiles(
                getDefaultProguardFile("proguard-android.txt"),
                "proguard-debug-rules.pro",
            )
            testProguardFile("proguard-test-rules.pro")
            buildConfigField("String", "VERSION_NAME", "\"${defaultConfig.versionName}\"")
        }
        release {
            isMinifyEnabled = true
            isCrunchPngs = false
            if (hasReleaseSigning) {
                signingConfig = signingConfigs.getByName("release")
            }
            proguardFiles(
                getDefaultProguardFile("proguard-android.txt"),
                "proguard-rules.pro",
            )
            buildConfigField("String", "VERSION_NAME", "\"${defaultConfig.versionName}\"")
        }
    }

    flavorDimensions += "version"
    val baseFlavor = "base"
    val playFlavor = "play"
    productFlavors {
        // F-Droid version, no google play services, no Wear OS support.
        create(baseFlavor) {
            dimension = "version"
        }
        // Google Play version, with google play services, Wear OS support.
        create(playFlavor) {
            dimension = "version"
            isDefault = true
        }
    }

    // Disables dependency metadata when building APKs.
    // If enabled, creates a file in app/build/outputs/sdk-dependencies/
    dependenciesInfo {
        val taskName = gradle.startParameter.taskRequests.toString().lowercase()
        val enabled = taskName.contains("assemble${playFlavor}release")
        includeInApk = enabled
        includeInBundle = enabled
    }

    buildFeatures {
        buildConfig = true
    }

    testOptions {
        animationsDisabled = true
    }

    sourceSets {
        // Adds exported schema location as test app assets.
        getByName("androidTest").assets.srcDir("$projectDir/../data_local/schemas")
    }
}

dependencies {
    implementation(project(":core"))
    implementation(project(":data_local"))
    implementation(project(":data_sync"))
    implementation(project(":resources"))
    implementation(project(":feature_main"))
    implementation(project(":feature_running_records"))
    implementation(project(":feature_running_records:api"))
    implementation(project(":feature_change_record_type"))
    implementation(project(":feature_records"))
    implementation(project(":feature_records_all"))
    implementation(project(":feature_change_record"))
    implementation(project(":feature_change_record:api"))
    implementation(project(":feature_change_running_record"))
    implementation(project(":feature_statistics"))
    implementation(project(":feature_statistics_detail"))
    implementation(project(":feature_settings"))
    implementation(project(":feature_settings:api"))
    implementation(project(":feature_settings:views"))
    implementation(project(":feature_dialogs"))
    implementation(project(":feature_dialogs:api"))
    implementation(project(":feature_widget"))
    implementation(project(":feature_notification"))
    implementation(project(":feature_categories"))
    implementation(project(":feature_change_category"))
    implementation(project(":feature_change_record_tag"))
    implementation(project(":feature_change_activity_filter"))
    implementation(project(":feature_archive"))
    implementation(project(":feature_tag_selection"))
    implementation(project(":feature_data_edit"))
    implementation(project(":feature_records_filter"))
    implementation(project(":feature_records_filter:api"))
    implementation(project(":feature_goals"))
    implementation(project(":feature_todos"))
    implementation(project(":feature_pomodoro"))
    implementation(project(":feature_complex_rules"))
    implementation(project(":feature_suggestions"))
    implementation(project(":feature_shortcuts"))
    implementation(project(":feature_reminders"))
    implementation(project(":feature_change_reminder"))
    implementation(project(":feature_change_shortcut"))
    implementation(project(":feature_change_complex_rule"))
    implementation(project(":feature_change_goals"))
    implementation(project(":feature_change_goals:api"))
    implementation(project(":feature_color_selection"))
    implementation(project(":feature_color_selection:api"))
    implementation(project(":feature_comment_selection"))
    implementation(project(":feature_comment_selection:api"))
    implementation(project(":feature_icon_selection"))
    implementation(project(":feature_icon_selection:api"))
    implementation(project(":feature_date_selection"))
    implementation(project(":feature_date_selection:api"))
    "playImplementation"(project(":feature_wear"))

    implementation(libs.androidx.room)
    implementation(libs.ktx.navigationFragment)
    implementation(libs.ktx.navigationUi)
    implementation(libs.google.dagger)

    ksp(libs.kapt.dagger)
    implementation(libs.androidx.hiltWork)
    ksp(libs.androidx.hiltWorkCompiler)
    kspAndroidTest(libs.kapt.dagger)

    testImplementation(libs.test.junit)

    androidTestImplementation(libs.uitest.junit)
    androidTestImplementation(libs.uitest.espresso)
    androidTestImplementation(libs.uitest.espressoContrib)
    androidTestImplementation(libs.uitest.dagger)
    androidTestImplementation(libs.uitest.room)
    androidTestImplementation(libs.uitest.rules)
}

marathon {
    name = "stt tests"
    retryStrategy {
        fixedQuota {
            retryPerTestQuota = 3
            totalAllowedRetryQuota = 100
        }
    }
    screenRecordConfiguration = ScreenRecordConfiguration(
        videoConfiguration = VideoConfiguration(enabled = false),
        screenshotConfiguration = ScreenshotConfiguration(enabled = false),
    )
}
