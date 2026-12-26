import io.ia.sdk.gradle.modl.task.SignModule
import java.security.MessageDigest
import java.util.zip.ZipFile

plugins {
    id("io.ia.sdk.modl") version "0.5.0"
}

// Ignition 8.3+ (Java 17 / jakarta.*) only — Ignition 8.1 (Java 11 / javax.*) is unsupported.
val javaReleaseTarget = 17
val sdkVersion = providers.gradleProperty("sdk_version").get()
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
    fileName.set("E1Stacks-${rawProjectVersion}.modl")
    id.set("com.e1pages.ignition.stacks")
    moduleVersion.set(ignitionNumericVersion)
    moduleDescription.set(
        "JD Edwards EnterpriseOne Stacks Perspective player, Gateway AIS proxy, OPC-UA tag bridge, and durable SQLite checkpoint store (Ignition 8.3+)."
    )
    requiredIgnitionVersion.set("8.3.0")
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

fun sha256Hex(bytes: ByteArray): String =
    MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

tasks.register("verifyWebBundleHash") {
    group = "verification"
    description = "Asserts the embedded UMD bundle inside the built .modl matches rondo-ignition-web/dist SHA-256."
    dependsOn("signModule")
    doLast {
        val distBundle = layout.projectDirectory.file("../rondo-ignition-web/dist/e1-stacks-perspective.umd.js").asFile
        if (!distBundle.exists()) {
            throw GradleException("Missing built web dist bundle at ${distBundle.absolutePath}. Run pnpm --filter @tamesystems/rondo-ignition-web build first.")
        }
        val expectedHash = sha256Hex(distBundle.readBytes())
        val buildDir = layout.buildDirectory.asFile.get()
        val isUnsigned = ignitionModule.skipModlSigning.get()
        val expectedModlName =
            if (isUnsigned) "E1Stacks-${rawProjectVersion}.unsigned.modl"
            else "E1Stacks-${rawProjectVersion}.modl"
        val modlFile = buildDir.resolve(expectedModlName)
        if (!modlFile.exists()) {
            throw GradleException("Built .modl artifact not found at ${modlFile.absolutePath}.")
        }

        var embeddedHash: String? = null
        ZipFile(modlFile).use { modlZip ->
            val gatewayJarEntry = modlZip.entries().asSequence().firstOrNull {
                it.name.startsWith("gateway-") && it.name.endsWith(".jar")
            } ?: throw GradleException("Gateway JAR not found inside ${modlFile.name}.")
            val jarBytes = modlZip.getInputStream(gatewayJarEntry).use { it.readBytes() }
            val tempJar = temporaryDir.resolve(gatewayJarEntry.name)
            tempJar.writeBytes(jarBytes)
            ZipFile(tempJar).use { jarZip ->
                val bundleEntry = jarZip.getEntry("mounted/e1-stacks-perspective.umd.js")
                    ?: throw GradleException("mounted/e1-stacks-perspective.umd.js missing inside ${gatewayJarEntry.name}.")
                val embeddedBytes = jarZip.getInputStream(bundleEntry).use { it.readBytes() }
                embeddedHash = sha256Hex(embeddedBytes)
            }
        }
        if (embeddedHash != expectedHash) {
            throw GradleException(
                "Stale .modl web bundle! dist SHA-256=$expectedHash but embedded SHA-256=$embeddedHash."
            )
        }
        logger.lifecycle("Verified ${modlFile.name} embedded web bundle SHA-256 == dist ($expectedHash).")
    }
}
