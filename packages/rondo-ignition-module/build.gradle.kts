import io.ia.sdk.gradle.modl.task.SignModule

plugins {
    id("io.ia.sdk.modl") version "0.5.0"
}

val ignitionTarget = providers.gradleProperty("ignitionTarget").orNull?.trim() ?: "8.3"
val isIgnition81 = ignitionTarget == "8.1"
val javaReleaseTarget = if (isIgnition81) 11 else 17
val sdkVersion =
    if (isIgnition81) providers.gradleProperty("sdk_version_81").orNull ?: "8.1.33"
    else providers.gradleProperty("sdk_version").get()
val rawProjectVersion =
    providers.gradleProperty("project_version").orNull
        ?: System.getenv("E1_MODL_VERSION")?.takeIf { it.isNotBlank() }
        ?: "0.1.0"
val ignitionNumericVersion = rawProjectVersion.substringBefore('-')

allprojects {
    group = "com.e1pages.ignition"
    version = rawProjectVersion
}

subprojects {
    apply(plugin = "java-library")

    tasks.withType<JavaCompile>().configureEach {
        options.encoding = "UTF-8"
        options.release.set(javaReleaseTarget)
    }

    tasks.withType<Test>().configureEach {
        useJUnitPlatform()
    }
}

fun signingProp(gradleName: String, envName: String): String? =
    providers.gradleProperty(gradleName).orNull?.takeIf { it.isNotBlank() }
        ?: System.getenv(envName)?.takeIf { it.isNotBlank() }

val signingKeystorePath = signingProp("ignition.signing.keystoreFile", "IGNITION_SIGNING_KEYSTORE_FILE")
val signingKeystorePw =
    signingProp("ignition.signing.keystorePassword", "IGNITION_SIGNING_KEYSTORE_PASSWORD")
val signingCertPath = signingProp("ignition.signing.certFile", "IGNITION_SIGNING_CERT_FILE")
val signingCertAlias = signingProp("ignition.signing.certAlias", "IGNITION_SIGNING_CERT_ALIAS")
val signingCertPw = signingProp("ignition.signing.certPassword", "IGNITION_SIGNING_CERT_PASSWORD")
val skipSigningProp = providers.gradleProperty("ignition.signing.skip").orNull
val hasSigningMaterial = signingKeystorePath != null && signingCertPath != null

ignitionModule {
    name.set("E1 Stacks Perspective")
    fileName.set(
        if (isIgnition81) "E1Stacks-${rawProjectVersion}-ign81.modl"
        else "E1Stacks-${rawProjectVersion}.modl"
    )
    id.set("com.e1pages.ignition.stacks")
    moduleVersion.set(ignitionNumericVersion)
    moduleDescription.set(
        "JD Edwards EnterpriseOne Stacks Perspective player, Gateway AIS proxy, OPC-UA tag bridge, and durable SQLite checkpoint store."
    )
    requiredIgnitionVersion.set(if (isIgnition81) "8.1.33" else "8.3.0")
    requiredFrameworkVersion.set("8")
    freeModule.set(true)

    projectScopes.putAll(
        mapOf(
            ":common" to "GD",
            ":gateway" to "G",
            ":designer" to "D",
        )
    )

    moduleDependencySpecs {
        register("com.inductiveautomation.perspective") {
            scope = "GD"
            required = true
        }
    }

    hooks.putAll(
        mapOf(
            "com.e1pages.ignition.stacks.gateway.E1StacksGatewayHook" to "G",
            "com.e1pages.ignition.stacks.designer.E1StacksDesignerHook" to "D",
        )
    )

    skipModlSigning.set(
        when {
            skipSigningProp != null -> skipSigningProp.toBoolean()
            else -> !hasSigningMaterial
        }
    )
}

tasks.withType<SignModule>().configureEach {
    if (signingKeystorePath != null) {
        keystorePath.set(signingKeystorePath)
    }
    if (signingKeystorePw != null) {
        keystorePw.set(signingKeystorePw)
    }
    if (signingCertPath != null) {
        certFilePath.set(signingCertPath)
    }
    if (signingCertAlias != null) {
        alias.set(signingCertAlias)
    }
    if (signingCertPw != null) {
        certPw.set(signingCertPw)
    }
}
