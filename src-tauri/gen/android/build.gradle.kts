buildscript {
    repositories {
        google()
        mavenCentral()
    }
    dependencies {
        classpath("com.android.tools.build:gradle:9.3.1")
        classpath("org.jetbrains.kotlin:kotlin-gradle-plugin:2.2.10")
    }
}

allprojects {
    repositories {
        google()
        mavenCentral()
    }

    // -------------------------------------------------------------------------
    // Pin Jackson to 2.13.5 for Android 7.x / Fire OS 6 (API 24-25) Support
    // -------------------------------------------------------------------------
    // Tauri's :tauri-android module pulls in jackson-databind 2.15.3, and
    // Jackson 2.14+ references java.lang.BootstrapMethodError (added in API 26),
    // which crashes PluginManager.<clinit> with NoClassDefFoundError on API 25.
    // Forcing 2.13.5 across all subprojects keeps API 21-25 compatibility intact.
    // -------------------------------------------------------------------------
    configurations.all {
        resolutionStrategy {
            force(
                "com.fasterxml.jackson.core:jackson-databind:2.13.5",
                "com.fasterxml.jackson.core:jackson-core:2.13.5",
                "com.fasterxml.jackson.core:jackson-annotations:2.13.5",
                "com.fasterxml.jackson.datatype:jackson-datatype-json-org:2.13.5"
            )
        }
    }
}

tasks.register("clean").configure {
    delete("build")
}

