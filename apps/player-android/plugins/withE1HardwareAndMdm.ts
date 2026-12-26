import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import {
  withAndroidManifest,
  withDangerousMod,
  withMainActivity,
  withMainApplication,
  type ConfigPlugin,
} from 'expo/config-plugins'

export interface E1HardwarePluginOptions {
  readonly androidPackage: string
  readonly zebraIntentAction?: string | undefined
  readonly honeywellIntentAction?: string | undefined
}

export const DEFAULT_ZEBRA_ACTION = 'com.tamesystems.floor.action.SCAN'
export const DEFAULT_HONEYWELL_ACTION = 'com.honeywell.decode.intent.action.SCAN'
const DATAWEDGE_API_RESULT_ACTION = 'com.symbol.datawedge.api.RESULT_ACTION'

/** Generates Android Enterprise Managed Configurations schema (`res/xml/e1_app_restrictions.xml`). */
export function buildAndroidAppRestrictionsXml(): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<restrictions xmlns:android="http://schemas.android.com/apk/res/android">
  <restriction
    android:key="aisBaseUrl"
    android:title="JD Edwards AIS Server URL (HTTPS)"
    android:description="Canonical HTTPS base URL for EnterpriseOne AIS (e.g. https://ais.example.com)."
    android:restrictionType="string" />
  <restriction
    android:key="lockServerUrl"
    android:title="Lock AIS Server URL"
    android:description="Prevents operators from modifying the managed AIS Server URL on the sign-in screen."
    android:restrictionType="bool"
    android:defaultValue="false" />
  <restriction
    android:key="scannerPreset"
    android:title="Hardware Scanner Preset"
    android:description="One of: keyboard-wedge, zebra-datawedge, honeywell-intent, camera."
    android:restrictionType="choice"
    android:defaultValue="keyboard-wedge" />
  <restriction
    android:key="defaultEnvironment"
    android:title="Default JDE Environment"
    android:description="Optional default EnterpriseOne environment (e.g. JPD920)."
    android:restrictionType="string" />
  <restriction
    android:key="defaultRole"
    android:title="Default JDE Role"
    android:description="Optional default EnterpriseOne role (e.g. *ALL)."
    android:restrictionType="string" />
  <restriction
    android:key="oidcIssuer"
    android:title="OIDC Issuer URL (HTTPS)"
    android:description="OpenID Connect issuer URL for one-tap SSO sign-in."
    android:restrictionType="string" />
  <restriction
    android:key="oidcClientId"
    android:title="OIDC Client ID"
    android:description="Public PKCE OAuth 2.0 client ID for this Android handheld app."
    android:restrictionType="string" />
  <restriction
    android:key="oidcScope"
    android:title="OIDC Scope"
    android:description="Optional space-delimited OIDC scopes (default: openid profile offline_access)."
    android:restrictionType="string" />
  <restriction
    android:key="catalogListOrchestration"
    android:title="Mode A Catalog List Orchestration"
    android:restrictionType="string" />
  <restriction
    android:key="catalogGetSpecOrchestration"
    android:title="Mode A Catalog Get Spec Orchestration"
    android:restrictionType="string" />
  <restriction
    android:key="catalogPublishOrchestration"
    android:title="Mode A Catalog Publish Orchestration"
    android:restrictionType="string" />
  <restriction
    android:key="catalogRolesOrchestration"
    android:title="Mode A Catalog User Roles Orchestration"
    android:restrictionType="string" />
  <restriction
    android:key="allowUnqualifiedWrites"
    android:title="Allow Unqualified Writes"
    android:description="Enables write effects while device journal storage is not qualified. Leave false (read-only) until device storage is qualified."
    android:restrictionType="bool"
    android:defaultValue="false" />
  <restriction
    android:key="trustManifest"
    android:title="Pinned Ed25519 Trust Manifest (JSON)"
    android:description="JSON trust manifest with version, publicKeys, and allowedEnvironments; required before production catalog stacks open."
    android:restrictionType="string" />
</restrictions>
`
}

const DATAWEDGE_PROVISIONING_KT = `  /** Auto-provisions a Zebra DataWedge profile bound to this app using Intent output. */
  @ReactMethod
  fun provisionDataWedgeProfile(profileName: String, intentAction: String, promise: Promise) {
    if (intentAction == "com.symbol.datawedge.api.RESULT_ACTION") {
      promise.resolve(false)
      return
    }
    if (intentAction != ZEBRA_ACTION && intentAction != HONEYWELL_ACTION) {
      promise.resolve(false)
      return
    }
    try {
      val intentConfig = Bundle().apply {
        putString("PLUGIN_NAME", "INTENT")
        putString("RESET_CONFIG", "true")
        putBundle("PARAM_LIST", Bundle().apply {
          putString("intent_output_enabled", "true")
          putString("intent_action", intentAction)
          putString("intent_delivery", "2")
        })
      }
      val keystrokeConfig = Bundle().apply {
        putString("PLUGIN_NAME", "KEYSTROKE")
        putString("RESET_CONFIG", "true")
        putBundle("PARAM_LIST", Bundle().apply {
          putString("keystroke_output_enabled", "false")
        })
      }
      val appEntry = Bundle().apply {
        putString("PACKAGE_NAME", reactCtx.packageName)
        putStringArray("ACTIVITY_LIST", arrayOf("*"))
      }
      val profileBundle = Bundle().apply {
        putString("PROFILE_NAME", profileName)
        putString("PROFILE_ENABLED", "true")
        putString("CONFIG_MODE", "CREATE_IF_NOT_EXIST")
        putParcelableArrayList("PLUGIN_CONFIG", arrayListOf(intentConfig, keystrokeConfig))
        putParcelableArray("APP_LIST", arrayOf(appEntry))
      }
      val command = "com.symbol.datawedge.api.SET_CONFIG"
      val id = UUID.randomUUID().toString()
      val configIntent = Intent("com.symbol.datawedge.api.ACTION").apply {
        setPackage("com.symbol.datawedge")
        putExtra(command, profileBundle)
        putExtra("SEND_RESULT", "COMPLETE_RESULT")
        putExtra("COMMAND_IDENTIFIER", id)
      }
      // Receiver, expiry, and cleanup all run on one looper.
      val main = Handler(Looper.getMainLooper())
      main.post {
        val resultReceiver = object : BroadcastReceiver(), Runnable {
          var registered = false

          fun finish(confirmed: Boolean) {
            if (!registered) return
            registered = false
            main.removeCallbacks(this)
            reactCtx.unregisterReceiver(this)
            promise.resolve(confirmed)
          }

          override fun run() = finish(false)

          override fun onReceive(context: Context, intent: Intent) {
            if (intent.getStringExtra("COMMAND_IDENTIFIER") != id ||
                intent.getStringExtra("COMMAND") != command) return
            @Suppress("DEPRECATION")
            val rows = intent.getParcelableArrayListExtra<Bundle>("RESULT_LIST").orEmpty()
            val modules = rows.map { it.getString("MODULE") }.toSet()
            finish(intent.getStringExtra("RESULT") != "FAILURE" &&
              modules.containsAll(listOf("INTENT", "KEYSTROKE", "APP_LIST")) &&
              rows.all { row ->
                val codes = row.getStringArray("RESULT_CODE")?.toList()
                  ?: listOfNotNull(row.getString("RESULT_CODE"))
                val success = row.getString("RESULT") == "SUCCESS" || codes.isNotEmpty()
                success && row.getString("RESULT") != "FAILURE" && codes.all { it == "SUCCESS" }
              })
          }
        }
        try {
          val filter = IntentFilter("com.symbol.datawedge.api.RESULT_ACTION").apply {
            addCategory(Intent.CATEGORY_DEFAULT)
          }
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            reactCtx.registerReceiver(resultReceiver, filter, Context.RECEIVER_EXPORTED)
          } else {
            @Suppress("DEPRECATION")
            reactCtx.registerReceiver(resultReceiver, filter)
          }
          resultReceiver.registered = true
          main.postDelayed(resultReceiver, 5000)
          reactCtx.sendBroadcast(configIntent)
        } catch (err: Exception) {
          if (resultReceiver.registered) resultReceiver.finish(false)
          else promise.reject("DATAWEDGE_CONFIG_ERROR", err.message, err)
        }
      }
    } catch (err: Exception) {
      promise.reject("DATAWEDGE_CONFIG_ERROR", err.message, err)
    }
  }`

const HONEYWELL_SCANNER_KT = `  /** Claims the Honeywell internal imager and binds Scan-to-Intent delivery to HONEYWELL_ACTION. */
  @ReactMethod
  fun claimHoneywellScanner(profileName: String, promise: Promise) {
    try {
      val props = Bundle().apply {
        putBoolean("DPR_DATA_INTENT", true)
        putString("DPR_DATA_INTENT_ACTION", HONEYWELL_ACTION)
        putString("DPR_DATA_INTENT_PACKAGE_NAME", reactCtx.packageName)
        putBoolean("DEC_CODE128_ENABLED", true)
      }
      val claim = Intent("com.honeywell.aidc.action.ACTION_CLAIM_SCANNER").apply {
        setPackage("com.intermec.datacollectionservice")
        putExtra("com.honeywell.aidc.extra.EXTRA_SCANNER", "dcs.scanner.imager")
        putExtra("com.honeywell.aidc.extra.EXTRA_PROFILE", profileName.ifBlank { "DEFAULT" })
        putExtra("com.honeywell.aidc.extra.EXTRA_PROPERTIES", props)
      }
      reactCtx.sendBroadcast(claim)
      promise.resolve(true)
    } catch (err: Exception) {
      promise.reject("HONEYWELL_CLAIM_ERROR", err.message, err)
    }
  }

  /** Releases any previously claimed Honeywell imager session. */
  @ReactMethod
  fun releaseHoneywellScanner(promise: Promise) {
    releaseHoneywellScannerInternal()
    promise.resolve(true)
  }

  private fun releaseHoneywellScannerInternal() {
    try {
      val release = Intent("com.honeywell.aidc.action.ACTION_RELEASE_SCANNER").apply {
        setPackage("com.intermec.datacollectionservice")
      }
      reactCtx.sendBroadcast(release)
    } catch (_: Exception) {
      // Non-Honeywell device or service unavailable.
    }
  }`

/** Generates `E1HardwareScannerModule.kt` for Zebra DataWedge & Honeywell Scan-to-Intent. */
export function buildHardwareScannerModuleKt(
  androidPackage: string,
  zebraAction: string,
  honeywellAction: string,
): string {
  return `package ${androidPackage}.hardware

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import java.util.UUID
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.DeviceEventManagerModule

/**
 * Native Android BroadcastReceiver module bridging Zebra DataWedge and Honeywell Scan-to-Intent
 * hardware barcode scans directly to JavaScript even when no TextInput has focus.
 */
class E1HardwareScannerModule(
  private val reactCtx: ReactApplicationContext,
) : ReactContextBaseJavaModule(reactCtx) {

  private var receiver: BroadcastReceiver? = null

  override fun getName(): String = "E1HardwareScanner"

  override fun initialize() {
    super.initialize()
    registerScannerReceiver()
  }

  override fun invalidate() {
    super.invalidate()
    releaseHoneywellScannerInternal()
    unregisterScannerReceiver()
  }

${HONEYWELL_SCANNER_KT}

  private fun registerScannerReceiver() {
    if (receiver != null) return
    val filter = IntentFilter().apply {
      addCategory(Intent.CATEGORY_DEFAULT)
      addAction(ZEBRA_ACTION)
      addAction(HONEYWELL_ACTION)
    }
    val broadcastReceiver = object : BroadcastReceiver() {
      override fun onReceive(context: Context?, intent: Intent?) {
        if (intent == null) return
        val action = intent.action ?: return
        // Never misinterpret DataWedge API command receipts as barcode scan data.
        if (action == "com.symbol.datawedge.api.RESULT_ACTION" ||
            intent.hasExtra("COMMAND_IDENTIFIER") ||
            intent.hasExtra("RESULT_LIST")) {
          return
        }
        val barcode = extractBarcode(intent) ?: return
        val symbology = extractSymbology(intent)
        val map = Arguments.createMap().apply {
          putString("barcode", barcode)
          putString("data", barcode)
          putString("action", action)
          if (!symbology.isNullOrEmpty()) {
            putString("symbology", symbology)
          }
        }
        val emitter = reactCtx.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
        emitter.emit(action, map)
      }
    }
    receiver = broadcastReceiver
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      reactCtx.registerReceiver(broadcastReceiver, filter, Context.RECEIVER_EXPORTED)
    } else {
      @Suppress("DEPRECATION")
      reactCtx.registerReceiver(broadcastReceiver, filter)
    }
  }

  private fun unregisterScannerReceiver() {
    val active = receiver ?: return
    receiver = null
    try {
      reactCtx.unregisterReceiver(active)
    } catch (_: IllegalArgumentException) {
      // Receiver was already unregistered.
    }
  }

  private fun extractBarcode(intent: Intent): String? {
    val keys = arrayOf(
      "com.symbol.datawedge.data_string",
      "com.motorolasolutions.emdk.datawedge.data_string",
      "data",
      "barcode",
    )
    for (key in keys) {
      val raw = intent.getStringExtra(key)?.trim()
      if (!raw.isNullOrEmpty()) return raw
    }
    return null
  }

  private fun extractSymbology(intent: Intent): String? {
    val keys = arrayOf("com.symbol.datawedge.label_type", "codeId", "symbology")
    for (key in keys) {
      val raw = intent.getStringExtra(key)?.trim()
      if (!raw.isNullOrEmpty()) return raw
    }
    return null
  }

${DATAWEDGE_PROVISIONING_KT}

  companion object {
    const val ZEBRA_ACTION = "${zebraAction}"
    const val HONEYWELL_ACTION = "${honeywellAction}"
  }
}
`
}

/** Generates `E1ManagedConfigModule.kt` reading Android Enterprise `RestrictionsManager`. */
export function buildManagedConfigModuleKt(androidPackage: string): string {
  return `package ${androidPackage}.hardware

import android.content.Context
import android.content.RestrictionsManager
import android.os.Bundle
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.WritableMap

/**
 * Exposes Android Enterprise Managed Configurations (Intune / SOTI MobiControl / Workspace ONE)
 * to JavaScript as \`NativeModules.E1ManagedConfig.getConfiguration()\`.
 */
class E1ManagedConfigModule(
  private val reactCtx: ReactApplicationContext,
) : ReactContextBaseJavaModule(reactCtx) {

  override fun getName(): String = "E1ManagedConfig"

  @ReactMethod
  fun getConfiguration(promise: Promise) {
    try {
      val manager = reactCtx.getSystemService(Context.RESTRICTIONS_SERVICE) as? RestrictionsManager
      val bundle = manager?.applicationRestrictions
      promise.resolve(bundleToMap(bundle))
    } catch (err: Exception) {
      promise.reject("MDM_CONFIG_ERROR", err.message, err)
    }
  }

  private fun bundleToMap(bundle: Bundle?): WritableMap {
    val map = Arguments.createMap()
    if (bundle == null) return map
    for (key in bundle.keySet()) {
      @Suppress("DEPRECATION")
      when (val value = bundle.get(key)) {
        is String -> map.putString(key, value)
        is Boolean -> map.putBoolean(key, value)
        is Int -> map.putInt(key, value)
        is Double -> map.putDouble(key, value)
        is Bundle -> map.putMap(key, bundleToMap(value))
      }
    }
    return map
  }
}
`
}

const ZEBRA_PRINTER_STATUS_KT = `  private fun hasBluetoothConnectGrant(): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
      return true
    }
    return ContextCompat.checkSelfPermission(
      reactCtx,
      Manifest.permission.BLUETOOTH_CONNECT,
    ) == PackageManager.PERMISSION_GRANTED
  }

  private fun queryZebraHostStatus(input: InputStream, output: OutputStream): Boolean {
    return try {
      output.write("~HS\\r\\n".toByteArray(StandardCharsets.US_ASCII))
      output.flush()
      val buf = ByteArray(512)
      val sb = StringBuilder()
      val deadline = System.currentTimeMillis() + 1500L
      while (System.currentTimeMillis() < deadline && sb.length < 512) {
        val n = try {
          input.read(buf)
        } catch (_: SocketTimeoutException) {
          break
        }
        if (n <= 0) break
        sb.append(String(buf, 0, n, StandardCharsets.US_ASCII))
        if (sb.count { it == '\\u0003' } >= 2) break
      }
      isZebraHostStatusReady(sb.toString())
    } catch (_: Exception) {
      false
    }
  }

  private fun isZebraHostStatusReady(raw: String): Boolean {
    val frames = Regex("\\\\u0002([^\\\\u0003]+)\\\\u0003")
      .findAll(raw)
      .map { it.groupValues[1].split(",").map(String::trim) }
      .toList()
    if (frames.size < 2) return false
    val line1 = frames[0]
    val line2 = frames[1]
    if (line1.size < 6 || line2.size < 4) return false
    val paperOut = line1[1] == "1"
    val paused = line1[2] == "1"
    val bufferFull = line1[5] == "1"
    val headUp = line2[2] == "1"
    val ribbonOut = line2[3] == "1"
    return !paperOut && !paused && !bufferFull && !headUp && !ribbonOut
  }

  @ReactMethod
  fun hasBluetoothPermission(promise: Promise) {
    promise.resolve(hasBluetoothConnectGrant())
  }`

const BLUETOOTH_PRINTER_METHODS_KT = `  @ReactMethod
  fun sendZplBluetooth(macAddress: String, zpl: String, promise: Promise) {
    val cleanMac = macAddress.trim().uppercase()
    if (cleanMac.isEmpty()) {
      promise.reject("ZPL_BT_INVALID", "Select a paired Bluetooth printer before printing.")
      return
    }
    if (!hasBluetoothConnectGrant()) {
      promise.reject("ZPL_BT_PERMISSION", "Bluetooth Connect permission is required on Android 12+ to print labels.")
      return
    }
    executor.execute {
      try {
        val manager = reactCtx.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager
        val adapter = manager?.adapter
          ?: throw IllegalStateException("Bluetooth adapter is unavailable on this device.")
        val device = adapter.getRemoteDevice(cleanMac)
        @Suppress("MissingPermission")
        val socket = device.createRfcommSocketToServiceRecord(SPP_UUID)
        var acknowledged = false
        socket.use { rfcomm ->
          @Suppress("MissingPermission")
          rfcomm.connect()
          val out = rfcomm.outputStream
          out.write(zpl.toByteArray(StandardCharsets.UTF_8))
          out.flush()
          acknowledged = queryZebraHostStatus(rfcomm.inputStream, out)
        }
        promise.resolve(Arguments.createMap().apply {
          putBoolean("sent", true)
          putBoolean("acknowledged", acknowledged)
        })
      } catch (err: SecurityException) {
        promise.reject("ZPL_BT_PERMISSION", "Bluetooth permission is required to print labels.", err)
      } catch (err: Exception) {
        promise.reject("ZPL_BT_ERROR", err.message ?: "Bluetooth label print failed.", err)
      }
    }
  }

  @ReactMethod
  fun listPairedBluetoothPrinters(promise: Promise) {
    if (!hasBluetoothConnectGrant()) {
      promise.reject("ZPL_BT_PERMISSION", "Bluetooth Connect permission is required on Android 12+ to list paired printers.")
      return
    }
    try {
      val manager = reactCtx.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager
      val adapter = manager?.adapter
      val list = Arguments.createArray()
      if (adapter != null) {
        @Suppress("MissingPermission")
        for (device in adapter.bondedDevices) {
          val entry = Arguments.createMap().apply {
            @Suppress("MissingPermission")
            putString("name", device.name ?: device.address)
            putString("address", device.address)
          }
          list.pushMap(entry)
        }
      }
      promise.resolve(list)
    } catch (err: SecurityException) {
      promise.reject("ZPL_BT_PERMISSION", "Bluetooth permission is required to list paired printers.", err)
    } catch (err: Exception) {
      promise.reject("ZPL_BT_LIST_ERROR", err.message ?: "Unable to query paired Bluetooth printers.", err)
    }
  }`

/** Generates `E1LabelPrinterModule.kt` supporting raw TCP (:9100) and Bluetooth SPP ZPL label printing with Zebra Link-OS ~HS status acknowledgement. */
export function buildLabelPrinterModuleKt(androidPackage: string): string {
  return `package ${androidPackage}.hardware

import android.Manifest
import android.bluetooth.BluetoothManager
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.content.ContextCompat
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import java.io.InputStream
import java.io.OutputStream
import java.net.InetSocketAddress
import java.net.Socket
import java.net.SocketTimeoutException
import java.nio.charset.StandardCharsets
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Native Android ZPL thermal label printer bridge (Zebra ZQ/ZT & Honeywell printers)
 * supporting raw TCP port 9100 sockets and Bluetooth Classic SPP (00001101-...),
 * with Android 12+ BLUETOOTH_CONNECT checks and Zebra Link-OS ~HS Host Status acknowledgement.
 */
class E1LabelPrinterModule(
  private val reactCtx: ReactApplicationContext,
) : ReactContextBaseJavaModule(reactCtx) {

  private val executor = Executors.newSingleThreadExecutor()
  private val watchdog = ScheduledThreadPoolExecutor(1).apply { removeOnCancelPolicy = true }

  override fun getName(): String = "E1LabelPrinter"

  override fun invalidate() {
    super.invalidate()
    executor.shutdownNow()
    // Keep already scheduled socket deadlines live during teardown.
    watchdog.shutdown()
  }

${ZEBRA_PRINTER_STATUS_KT}

  @ReactMethod
  fun sendZplTcp(host: String, port: Int, zpl: String, timeoutMs: Int, promise: Promise) {
    val cleanHost = host.trim()
    if (cleanHost.isEmpty() || port !in 1..65535) {
      promise.reject("ZPL_TCP_INVALID", "Enter a valid printer IP/hostname and TCP port.")
      return
    }
    executor.execute {
      try {
        var acknowledged = false
        Socket().use { socket ->
          val timeout = timeoutMs.coerceIn(1, 120000)
          socket.connect(InetSocketAddress(cleanHost, port), timeout)
          socket.soTimeout = timeout.coerceAtMost(1500)
          val finished = AtomicBoolean(false)
          val alarm = watchdog.schedule({
            if (finished.compareAndSet(false, true)) socket.close()
          }, timeout.toLong(), TimeUnit.MILLISECONDS)
          try {
            val out = socket.getOutputStream()
            out.write(zpl.toByteArray(StandardCharsets.UTF_8))
            out.flush()
            acknowledged = queryZebraHostStatus(socket.getInputStream(), out)
            if (!finished.compareAndSet(false, true)) throw SocketTimeoutException("Printer write timed out.")
          } finally {
            alarm.cancel(false)
          }
        }
        promise.resolve(Arguments.createMap().apply {
          putBoolean("sent", true)
          putBoolean("acknowledged", acknowledged)
        })
      } catch (err: Exception) {
        promise.reject("ZPL_TCP_ERROR", err.message ?: "TCP label print failed.", err)
      }
    }
  }

${BLUETOOTH_PRINTER_METHODS_KT}

  companion object {
    private val SPP_UUID: UUID = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB")
  }
}
`
}

/** Generates `E1ConnectivityModule.kt` tracking Android LAN/Wi-Fi transport state without internet generate_204 checks. */
export function buildConnectivityModuleKt(androidPackage: string): string {
  return `package ${androidPackage}.hardware

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.DeviceEventManagerModule

/**
 * Native Android ConnectivityManager bridge for air-gapped warehouse Wi-Fi / LANs.
 * Checks active network transport (Wi-Fi / Cellular / Ethernet) without requiring
 * NET_CAPABILITY_VALIDATED (which fails on LANs that block Google generate_204).
 */
class E1ConnectivityModule(
  private val reactCtx: ReactApplicationContext,
) : ReactContextBaseJavaModule(reactCtx) {

  private var callback: ConnectivityManager.NetworkCallback? = null

  override fun getName(): String = "E1Connectivity"

  override fun initialize() {
    super.initialize()
    registerNetworkCallback()
  }

  override fun invalidate() {
    super.invalidate()
    val cm = reactCtx.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
    val active = callback
    callback = null
    if (cm != null && active != null) {
      try {
        cm.unregisterNetworkCallback(active)
      } catch (_: Exception) {
        // Already unregistered.
      }
    }
  }

  private fun hasLocalTransport(): Boolean {
    val cm = reactCtx.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
      ?: return false
    val network = cm.activeNetwork ?: return false
    val caps = cm.getNetworkCapabilities(network) ?: return false
    return caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ||
      caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) ||
      caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)
  }

  private fun emitState(connected: Boolean) {
    val map = Arguments.createMap().apply { putBoolean("connected", connected) }
    reactCtx.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
      .emit("E1ConnectivityChanged", map)
  }

  private fun registerNetworkCallback() {
    if (callback != null) return
    val cm = reactCtx.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
    val netCallback = object : ConnectivityManager.NetworkCallback() {
      override fun onAvailable(network: Network) = emitState(true)
      override fun onLost(network: Network) = emitState(hasLocalTransport())
    }
    callback = netCallback
    try {
      cm.registerDefaultNetworkCallback(netCallback)
    } catch (_: Exception) {
      callback = null
    }
  }

  @ReactMethod
  fun isConnected(promise: Promise) {
    promise.resolve(hasLocalTransport())
  }
}
`
}

/** Generates `E1HardwarePackage.kt` registering the scanner, MDM, connectivity, and ZPL label printer native modules. */
export function buildHardwarePackageKt(androidPackage: string): string {
  return `package ${androidPackage}.hardware

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ViewManager

class E1HardwarePackage : ReactPackage {
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
    listOf(
      E1HardwareScannerModule(reactContext),
      E1ManagedConfigModule(reactContext),
      E1LabelPrinterModule(reactContext),
      E1ConnectivityModule(reactContext),
    )

  override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> =
    emptyList()
}
`
}

/** Injects rugged physical keypad (F1–F10, Enter, Escape) event forwarding into `MainActivity.kt`. */
export function injectHardwareKeyDispatcherInMainActivity(source: string): string {
  if (source.includes('E1HardwareKey')) {
    return source
  }
  let updated = source
  const imports = [
    'import android.view.KeyEvent',
    'import com.facebook.react.modules.core.DeviceEventManagerModule',
  ]
  for (const imp of imports) {
    if (!updated.includes(imp)) {
      updated = updated.replace(/^(package [^\n]+\n)/, `$1${imp}\n`)
    }
  }
  const methodSnippet = `
  override fun dispatchKeyEvent(event: KeyEvent): Boolean {
    if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) {
      val mapped = when (event.keyCode) {
        KeyEvent.KEYCODE_F1 -> "F1"
        KeyEvent.KEYCODE_F2 -> "F2"
        KeyEvent.KEYCODE_F3 -> "F3"
        KeyEvent.KEYCODE_F4 -> "F4"
        KeyEvent.KEYCODE_F5 -> "F5"
        KeyEvent.KEYCODE_F6 -> "F6"
        KeyEvent.KEYCODE_F7 -> "F7"
        KeyEvent.KEYCODE_F8 -> "F8"
        KeyEvent.KEYCODE_F9 -> "F9"
        KeyEvent.KEYCODE_F10 -> "F10"
        KeyEvent.KEYCODE_ESCAPE -> "Escape"
        else -> null
      }
      if (mapped != null) {
        reactInstanceManager?.currentReactContext
          ?.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
          ?.emit("E1HardwareKey", mapped)
      }
    }
    return super.dispatchKeyEvent(event)
  }
`
  const lastBrace = updated.lastIndexOf('}')
  if (lastBrace >= 0) {
    updated = `${updated.slice(0, lastBrace)}${methodSnippet}}\n`
  }
  return updated
}

function injectHardwarePackageInMainApp(source: string, androidPackage: string): string {
  const importLine = `import ${androidPackage}.hardware.E1HardwarePackage`
  let updated = source
  if (!updated.includes(importLine)) {
    updated = updated.replace(/^(package [^\n]+\n)/, `$1\n${importLine}\n`)
  }
  if (!updated.includes('add(E1HardwarePackage())')) {
    updated = updated.replace(
      /(PackageList\(this\)\.packages\.apply\s*\{)/,
      `$1\n              add(E1HardwarePackage())`,
    )
  }
  return updated
}

function ensureManifestPermission(
  permissions: { $: Record<string, string | undefined> }[],
  name: string,
  extraAttrs?: Record<string, string>,
): void {
  if (permissions.some((entry) => entry.$['android:name'] === name)) {
    return
  }
  permissions.push({
    $: {
      'android:name': name,
      ...extraAttrs,
    },
  })
}

/**
 * Expo Config Plugin wiring native Android Zebra DataWedge / Honeywell Scan-to-Intent
 * BroadcastReceiver, DataWedge profile auto-provisioning, Android 12+ Bluetooth permissions,
 * local ConnectivityManager bridge, and Android Enterprise MDM AppConfig.
 */
export const withE1HardwareAndMdm: ConfigPlugin<E1HardwarePluginOptions> = (config, options) => {
  const zebraAction =
    options.zebraIntentAction && options.zebraIntentAction !== DATAWEDGE_API_RESULT_ACTION
      ? options.zebraIntentAction
      : DEFAULT_ZEBRA_ACTION
  const honeywellAction = options.honeywellIntentAction ?? DEFAULT_HONEYWELL_ACTION
  const pkgPath = options.androidPackage.replaceAll('.', '/')

  const withManifest = withAndroidManifest(config, (result) => {
    const app = result.modResults.manifest.application?.[0]
    if (!app) {
      throw new Error('Android manifest application entry is required.')
    }
    const meta = app['meta-data'] ?? []
    const key = 'android.content.APP_RESTRICTIONS'
    if (!meta.some((entry) => entry.$['android:name'] === key)) {
      meta.push({
        $: {
          'android:name': key,
          'android:resource': '@xml/e1_app_restrictions',
        },
      })
      app['meta-data'] = meta
    }
    const permissions = (result.modResults.manifest['uses-permission'] ?? []) as {
      $: Record<string, string | undefined>
    }[]
    ensureManifestPermission(permissions, 'android.permission.ACCESS_NETWORK_STATE')
    ensureManifestPermission(permissions, 'android.permission.BLUETOOTH', {
      'android:maxSdkVersion': '30',
    })
    ensureManifestPermission(permissions, 'android.permission.BLUETOOTH_ADMIN', {
      'android:maxSdkVersion': '30',
    })
    ensureManifestPermission(permissions, 'android.permission.BLUETOOTH_CONNECT')
    ensureManifestPermission(permissions, 'android.permission.BLUETOOTH_SCAN', {
      'android:usesPermissionFlags': 'neverForLocation',
    })
    result.modResults.manifest['uses-permission'] = permissions as NonNullable<
      (typeof result.modResults.manifest)['uses-permission']
    >
    return result
  })

  const withMainApp = withMainApplication(withManifest, (result) => {
    if (result.modResults.language === 'kt') {
      result.modResults.contents = injectHardwarePackageInMainApp(
        result.modResults.contents,
        options.androidPackage,
      )
    }
    return result
  })

  const withKeypad = withMainActivity(withMainApp, (result) => {
    if (result.modResults.language === 'kt') {
      result.modResults.contents = injectHardwareKeyDispatcherInMainActivity(
        result.modResults.contents,
      )
    }
    return result
  })

  return withDangerousMod(withKeypad, [
    'android',
    async (result) => {
      const root = result.modRequest.platformProjectRoot
      const xmlDir = join(root, 'app/src/main/res/xml')
      const ktDir = join(root, 'app/src/main/java', pkgPath, 'hardware')
      await mkdir(xmlDir, { recursive: true })
      await mkdir(ktDir, { recursive: true })
      await writeFile(
        join(xmlDir, 'e1_app_restrictions.xml'),
        buildAndroidAppRestrictionsXml(),
        'utf8',
      )
      await writeFile(
        join(ktDir, 'E1HardwareScannerModule.kt'),
        buildHardwareScannerModuleKt(options.androidPackage, zebraAction, honeywellAction),
        'utf8',
      )
      await writeFile(
        join(ktDir, 'E1ManagedConfigModule.kt'),
        buildManagedConfigModuleKt(options.androidPackage),
        'utf8',
      )
      await writeFile(
        join(ktDir, 'E1LabelPrinterModule.kt'),
        buildLabelPrinterModuleKt(options.androidPackage),
        'utf8',
      )
      await writeFile(
        join(ktDir, 'E1ConnectivityModule.kt'),
        buildConnectivityModuleKt(options.androidPackage),
        'utf8',
      )
      await writeFile(
        join(ktDir, 'E1HardwarePackage.kt'),
        buildHardwarePackageKt(options.androidPackage),
        'utf8',
      )
      return result
    },
  ])
}
