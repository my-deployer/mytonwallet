plugins {
    id("io.mywallet.android.library")
    alias(libs.plugins.google.devtools.ksp)
}

android {
    namespace = "io.mywallet.app_air.walletcore"
    testOptions.unitTests.isReturnDefaultValues = true
}

val airSubModulePath = project.property("airSubModulePath")

dependencies {
    ksp(libs.moshi.codegen)
    testImplementation(libs.org.json)
    implementation(libs.moshi.core)
    implementation(libs.moshi.kotlin)
    implementation(libs.moshi.adapters)
    implementation(libs.kotlin.reflect)
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.appcompat)
    implementation(libs.material)
    implementation(libs.androidx.webkit)
    implementation(libs.install.referrer)
    implementation(libs.firebase.messaging)
    implementation(libs.androidx.work.runtime.ktx)
    implementation(libs.tweetnacl)
    implementation(project("$airSubModulePath:WalletContext"))
    implementation(project("$airSubModulePath:WalletBaseContext"))
    implementation(project("$airSubModulePath:Icons"))
    implementation(project("$airSubModulePath:NativeEnclave"))
    implementation(project("$airSubModulePath:WalletNative"))
}
