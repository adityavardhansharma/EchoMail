plugins {
  id("com.android.application")
  id("org.jetbrains.kotlin.android")
  id("com.margelo.nitroui")
}

// Release signing comes from the environment (GitHub secrets in .github/workflows/android.yml).
// Every release is signed with the same key, so each new APK installs over the last one as an update.
val releaseKeystore: String? = System.getenv("ECHOMAIL_KEYSTORE")
val wantsRelease = gradle.startParameter.taskNames.any { it.contains("Release", ignoreCase = true) }

android {
  namespace = "com.echomail.android"
  compileSdk = 36
  ndkVersion = "29.0.14206865"
  defaultConfig {
    applicationId = "com.echomail.android"
    minSdk = 26
    targetSdk = 36
    // CI passes the run number, so every build is a higher version than the last.
    versionCode = (System.getenv("ECHOMAIL_VERSION_CODE") ?: "1").toInt()
    versionName = System.getenv("ECHOMAIL_VERSION_NAME") ?: "0.0.0-dev"
  }
  signingConfigs {
    getByName("debug") {
      storeFile = file("debug.keystore")
      storePassword = "android"
      keyAlias = "androiddebugkey"
      keyPassword = "android"
    }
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
    getByName("debug") {
      signingConfig = signingConfigs.getByName("debug")
    }
    getByName("release") {
      isMinifyEnabled = true
      isShrinkResources = true
      proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
      // Never ship a release signed with the public debug key: no keystore, no release build.
      if (releaseKeystore != null) {
        signingConfig = signingConfigs.getByName("release")
      } else if (wantsRelease) {
        throw GradleException("Release builds need ECHOMAIL_KEYSTORE and its passwords. See mobile/README.md.")
      }
    }
  }
}

dependencies {
  val runtime = project(":runtime")
  implementation(runtime)
}
