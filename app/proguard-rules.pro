-dontobfuscate

# Preserve Kotlin metadata, annotations, and generic signatures needed by Retrofit + Moshi KotlinJsonAdapterFactory
-keepattributes RuntimeVisibleAnnotations,RuntimeVisibleParameterAnnotations,Signature,InnerClasses,EnclosingMethod
-keep class kotlin.Metadata { *; }

# Keep all Retrofit service interfaces and Moshi DTOs in data_sync.api (fields, constructors, getters, default args)
-keep class com.example.util.simpletimetracker.data_sync.api.** { *; }
-keepclassmembers class com.example.util.simpletimetracker.data_sync.api.** { *; }

# Keep Moshi Kotlin reflection adapter and Kotlin reflect metadata
-keep class com.squareup.moshi.kotlin.reflect.KotlinJsonAdapterFactory { *; }
-keep class kotlin.reflect.jvm.internal.** { *; }
