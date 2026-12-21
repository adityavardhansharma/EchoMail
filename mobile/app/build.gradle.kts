plugins {
  id("com.android.application")
  id("org.jetbrains.kotlin.android")
  id("org.jetbrains.kotlin.plugin.compose")
  id("org.jetbrains.kotlin.plugin.serialization")
}

// Release signing comes from the environment (GitHub secrets in .github/workflows/android.yml).
// Every release is signed with the same key, so each new APK installs over the last one as an update.
val releaseKeystore: String? = System.getenv("ECHOMAIL_KEYSTORE")
val wantsRelease = gradle.startParameter.taskNames.any { it.contains("Release", ignoreCase = true) }

android {
  namespace = "com.echomail.android"
  compileSdk = 35

  defaultConfig {
    applicationId = "com.echomail.android"
    minSdk = 26
    targetSdk = 35
    // CI passes the run number, so every build is a higher version than the last.
    versionCode = (System.getenv("ECHOMAIL_VERSION_CODE") ?: "1").toInt()
    versionName = System.getenv("ECHOMAIL_VERSION_NAME") ?: "0.0.0-dev"
    testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    // The production deployment, like released desktop builds (CLAUDE.md).
    buildConfigField("String", "CONVEX_URL", "\"${System.getenv("ECHOMAIL_CONVEX_URL") ?: "https://silent-echidna-641.convex.cloud"}\"")
    // Resend's OAuth client id (public). Empty = sign-up and reconnect use an API key instead.
    buildConfigField("String", "RESEND_CLIENT_ID", "\"${System.getenv("ECHOMAIL_RESEND_CLIENT_ID") ?: ""}\"")
    ndk { abiFilters += listOf("arm64-v8a") }
  }

  signingConfigs {
    if (releaseKeystore != null) {
      create("release") {
        storeFile = file(releaseKeystore)
        storePassword = System.getenv("ECHOMAIL_KEYSTORE_PASSWORD")
        keyAlias = System.getenv("ECHOMAIL_KEY_ALIAS")
        keyPassword = System.getenv("ECHOMAIL_KEY_PASSWORD")
      }
    }
  }

  buildTypes {
    getByName("release") {
      isMinifyEnabled = true
      isShrinkResources = true
      proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
      // Never ship a release signed with a public debug key: no keystore, no release build.
      if (releaseKeystore != null) {
        signingConfig = signingConfigs.getByName("release")
      } else if (wantsRelease) {
        throw GradleException("Release builds need ECHOMAIL_KEYSTORE and its passwords. See mobile/README.md.")
      }
    }
  }

  // This check (for LiveData, which the app doesn't use) crashes on Kotlin 2.1 and fails the release build.
  lint { disable += "NullSafeMutableLiveData" }
  buildFeatures {
    compose = true
    buildConfig = true
  }

  compileOptions {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
  }
  kotlinOptions { jvmTarget = "17" }

  packaging { resources.excludes += listOf("/META-INF/{AL2.0,LGPL2.1}", "/META-INF/*.version", "DebugProbesKt.bin") }
}

dependencies {
  val composeBom = platform("androidx.compose:compose-bom:2025.12.00")
  implementation(composeBom)
  implementation("androidx.compose.ui:ui")
  implementation("androidx.compose.foundation:foundation")
  implementation("androidx.compose.animation:animation")
  implementation("androidx.activity:activity-compose:1.9.3")
  implementation("androidx.core:core-ktx:1.15.0")
  implementation("androidx.lifecycle:lifecycle-runtime-compose:2.8.7")
  implementation("androidx.lifecycle:lifecycle-process:2.8.7")
  implementation("androidx.browser:browser:1.8.0")
  implementation("androidx.webkit:webkit:1.16.0")
  implementation("androidx.profileinstaller:profileinstaller:1.4.1")
  implementation("androidx.work:work-runtime-ktx:2.10.0")
  implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
  implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.7.3")
  implementation("com.squareup.okhttp3:okhttp:4.12.0")
  debugImplementation("androidx.compose.ui:ui-tooling")
  testImplementation("junit:junit:4.13.2")
  debugImplementation("androidx.compose.ui:ui-test-manifest")
  androidTestImplementation("androidx.test:core-ktx:1.6.1")
  androidTestImplementation("androidx.test:runner:1.6.2")
  androidTestImplementation("androidx.test.ext:junit:1.2.1")
}
