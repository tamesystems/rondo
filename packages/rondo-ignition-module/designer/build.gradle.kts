val sdkVersion = providers.gradleProperty("sdk_version").get()

dependencies {
    implementation(project(":common"))

    compileOnly("com.inductiveautomation.ignitionsdk:ignition-common:$sdkVersion")
    compileOnly("com.inductiveautomation.ignitionsdk:designer-api:$sdkVersion")
    compileOnly("com.inductiveautomation.ignitionsdk:perspective-common:$sdkVersion")
    compileOnly("com.inductiveautomation.ignitionsdk:perspective-designer:$sdkVersion")

    testImplementation("com.inductiveautomation.ignitionsdk:ignition-common:$sdkVersion")
    testImplementation("com.inductiveautomation.ignitionsdk:designer-api:$sdkVersion")
    testImplementation("com.inductiveautomation.ignitionsdk:perspective-common:$sdkVersion")
    testImplementation("com.inductiveautomation.ignitionsdk:perspective-designer:$sdkVersion")
    testImplementation(platform("org.junit:junit-bom:5.11.4"))
    testImplementation("org.junit.jupiter:junit-jupiter")
    testRuntimeOnly("org.junit.platform:junit-platform-launcher")
}
