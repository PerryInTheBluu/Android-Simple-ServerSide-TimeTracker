package com.example.util.simpletimetracker

object Base {
    const val applicationId = "de.piusdischinger.timetracker"
    const val namespace = "com.example.util.simpletimetracker"

    // App/wear versionCode and versionName live in root version.properties to keep buildSrc cache-stable.
    const val minSDK = 21
    const val currentSDK = 36

    const val minSDKWear = 26
    const val currentSDKWear = currentSDK
    const val targetSDKWear = 35

    // Raise after wear api changes.
    const val wearApiVersion = 9
}
