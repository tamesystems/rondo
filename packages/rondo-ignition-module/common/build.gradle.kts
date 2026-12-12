val sdkVersion = providers.gradleProperty("sdk_version").get()

dependencies {
    compileOnly("com.inductiveautomation.ignitionsdk:ignition-common:$sdkVersion")
    compileOnly("com.inductiveautomation.ignitionsdk:perspective-common:$sdkVersion")

    testImplementation("com.inductiveautomation.ignitionsdk:ignition-common:$sdkVersion")
    testImplementation("com.inductiveautomation.ignitionsdk:perspective-common:$sdkVersion")
    testImplementation(platform("org.junit:junit-bom:5.11.4"))
    testImplementation("org.junit.jupiter:junit-jupiter")
    testRuntimeOnly("org.junit.platform:junit-platform-launcher")
}
