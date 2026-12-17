plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "app.chatguard"
    compileSdk = 34

    defaultConfig {
        applicationId = "app.chatguard"
        minSdk = 26 // Android 8.0 - NotificationListenerService + notification channels
        targetSdk = 34
        versionCode = 1
        versionName = "0.1.0"

        // Backend base URL. 10.0.2.2 is the host machine as seen from the Android emulator.
        // Override per build type or with a real HTTPS URL before shipping.
        buildConfigField("String", "ANALYZE_BASE_URL", "\"http://10.0.2.2:8787\"")
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
        }
    }
    buildFeatures { buildConfig = true }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("com.google.android.material:material:1.12.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.8.1")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    // Queues the cloud analysis and retries it when the network returns (offline resilience).
    implementation("androidx.work:work-runtime-ktx:2.9.1")
    // On-device OCR. Tesseract supports Thai script (ML Kit's text recognition does not),
    // and runs fully offline so screenshots never leave the device.
    implementation("com.github.adaptech-cz.Tesseract4Android:tesseract4android:4.8.0")
}
