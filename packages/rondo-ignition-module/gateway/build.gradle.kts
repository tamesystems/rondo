val sdkVersion = providers.gradleProperty("sdk_version").get()

val webDistDir = rootProject.layout.projectDirectory.dir("../rondo-ignition-web/dist")
val generatedResourcesRoot = layout.buildDirectory.dir("generated-resources")

val copyWebBundle = tasks.register<Copy>("copyWebBundle") {
    from(webDistDir) {
        include("e1-stacks-perspective.umd.js")
        include("e1-stacks-perspective.es.js")
        include("*.css")
    }
    into(generatedResourcesRoot.map { it.dir("mounted") })
}

tasks.named<ProcessResources>("processResources") {
    dependsOn(copyWebBundle)
}

sourceSets.named("main") {
    resources.srcDir(generatedResourcesRoot)
}

dependencies {
    implementation(project(":common"))
    modlImplementation("org.xerial:sqlite-jdbc:3.49.1.0")

    compileOnly("com.inductiveautomation.ignitionsdk:ignition-common:$sdkVersion")
    compileOnly("com.inductiveautomation.ignitionsdk:gateway-api:$sdkVersion")
    compileOnly("com.inductiveautomation.ignitionsdk:perspective-common:$sdkVersion")
    compileOnly("com.inductiveautomation.ignitionsdk:perspective-gateway:$sdkVersion")

    testImplementation("com.inductiveautomation.ignitionsdk:ignition-common:$sdkVersion")
    testImplementation("com.inductiveautomation.ignitionsdk:gateway-api:$sdkVersion")
    testImplementation("com.inductiveautomation.ignitionsdk:perspective-common:$sdkVersion")
    testImplementation("com.inductiveautomation.ignitionsdk:perspective-gateway:$sdkVersion")
    testImplementation(platform("org.junit:junit-bom:5.11.4"))
    testImplementation("org.junit.jupiter:junit-jupiter")
    testRuntimeOnly("org.junit.platform:junit-platform-launcher")
}
