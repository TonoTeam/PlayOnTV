// SPDX-License-Identifier: MIT

import java.io.File
import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
}

fun resolveNodeBinary(): String {
    val fromProp = project.findProperty("nodeBinary")?.toString()?.trim()?.takeIf { it.isNotEmpty() }
    if (fromProp != null) return fromProp
    val fromEnv = System.getenv("NODE_BIN")?.trim()?.takeIf { it.isNotEmpty() }
    if (fromEnv != null) return fromEnv
    val isWindows = System.getProperty("os.name").lowercase().contains("win")
    val candidates = if (isWindows) listOf("node.exe", "node.cmd", "node") else listOf("node")
    val pathEnv = System.getenv("PATH").orEmpty()
    for (dir in pathEnv.split(File.pathSeparator)) {
        if (dir.isBlank()) continue
        for (name in candidates) {
            val candidate = File(dir, name)
            if (candidate.isFile && candidate.canExecute()) {
                return candidate.absolutePath
            }
        }
    }
    return "node"
}

val rawGamesStagingDir = layout.buildDirectory.dir("intermediates/webGamesRaw")
val generatedGamesAssetsDir = layout.buildDirectory.dir("generated/webGamesAssets")
val webGamesSourceDir = rootProject.projectDir.parentFile.resolve("games")
val bundlerScript = rootProject.file("scripts/build_tv_bundle.mjs")
val offlineCdnMapFile = rootProject.file("scripts/offline_cdn_map.json")

val syncWebGames by tasks.registering(Sync::class) {
    from(webGamesSourceDir) {
        exclude(
            "tennis/logs/**",
            "tennis/assets/Xbot.glb",
            "node_modules/**",
            "**/.DS_Store",
            "**/*.log",
            "**/*.tmp",
        )
    }
    into(rawGamesStagingDir.map { it.dir("games") })
}

val transpileTvGames by tasks.registering(Exec::class) {
    dependsOn(syncWebGames)
    inputs.file(bundlerScript)
    inputs.dir(syncWebGames.map { it.destinationDir })
    inputs.dir(file("src/main/assets/vendor/three"))
    if (offlineCdnMapFile.exists()) {
        inputs.file(offlineCdnMapFile)
    }
    outputs.dir(generatedGamesAssetsDir)

    val rawGamesDirProvider = syncWebGames.map { it.destinationDir }
    val outGamesFile = generatedGamesAssetsDir.get().dir("games").asFile
    doFirst {
        project.delete(outGamesFile)
        project.copy {
            from(rawGamesDirProvider.get())
            into(outGamesFile)
        }
    }

    commandLine(
        resolveNodeBinary(),
        bundlerScript.absolutePath,
        outGamesFile.absolutePath,
    )
}

android {
    namespace = "com.tonoteam.playontv"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.tonoteam.playontv"
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "0.1.0"
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures {
        buildConfig = true
    }

    lint {
        abortOnError = true
        warningsAsErrors = false
    }

    sourceSets {
        getByName("main") {
            assets.srcDir(transpileTvGames)
        }
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(JvmTarget.JVM_17)
    }
}

tasks.named("preBuild") {
    dependsOn(transpileTvGames)
}

tasks.matching { it.name.startsWith("merge") && it.name.endsWith("Assets") }.configureEach {
    dependsOn(transpileTvGames)
}

dependencies {
    implementation(project(":protocol"))
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.appcompat)
    implementation(libs.androidx.webkit)
    testImplementation(libs.junit)
}
