import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { withDangerousMod, withInfoPlist, type ConfigPlugin } from 'expo/config-plugins'

// Expo Config Plugin providing iOS Enterprise native module parity with Android:
// 1. `E1ManagedConfig` reading `UserDefaults.standard.dictionary(forKey: "com.apple.configuration.managed")`
//    (Microsoft Intune, Jamf Pro, Workspace ONE MDM AppConfig).
// 2. `E1LabelPrinter` sending raw Zebra ZPL over TCP :9100 (`Network.framework`) and paired Bluetooth
//    accessory streams (`ExternalAccessory` / `CoreBluetooth`).

export interface E1IosEnterprisePluginOptions {
  readonly bundleIdentifier: string
}

/** Generates `E1IosEnterpriseModule.swift` exposing `E1ManagedConfig` and `E1LabelPrinter` on iOS. */
export function buildIosEnterpriseModuleSwift(): string {
  return `import Foundation
import Network
import ExternalAccessory
import React

@objc(E1ManagedConfig)
class E1ManagedConfig: NSObject {
  @objc
  static func requiresMainQueueSetup() -> Bool {
    return false
  }

  @objc(getConfiguration:rejecter:)
  func getConfiguration(
    _ resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    let managed = UserDefaults.standard.dictionary(forKey: "com.apple.configuration.managed") ?? [:]
    var out: [String: Any] = [:]
    for (key, value) in managed {
      if let str = value as? String {
        out[key] = str
      } else if let num = value as? NSNumber {
        out[key] = num
      }
    }
    resolve(out)
  }
}

@objc(E1LabelPrinter)
class E1LabelPrinter: NSObject {
  @objc
  static func requiresMainQueueSetup() -> Bool {
    return false
  }

  @objc(sendZplTcp:port:zpl:timeoutMs:resolver:rejecter:)
  func sendZplTcp(
    _ host: String,
    port: NSNumber,
    zpl: String,
    timeoutMs: NSNumber,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    let cleanHost = host.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !cleanHost.isEmpty, let nwPort = NWEndpoint.Port(rawValue: port.uint16Value) else {
      reject("PRINTER_HOST_INVALID", "Enter a valid printer host and port.", nil)
      return
    }
    guard let payload = zpl.data(using: .utf8) else {
      reject("PRINTER_ZPL_INVALID", "Could not encode ZPL payload as UTF-8.", nil)
      return
    }
    let connection = NWConnection(host: NWEndpoint.Host(cleanHost), port: nwPort, using: .tcp)
    let queue = DispatchQueue(label: "org.e1pages.zpl.tcp")
    var settled = false
    let finish: (Bool, String?, Error?) -> Void = { ok, msg, err in
      if settled { return }
      settled = true
      connection.cancel()
      if ok {
        // Network send completion is transport handoff only; no printer acknowledgement was read.
        resolve(["sent": true, "acknowledged": false])
      } else {
        reject("PRINTER_TCP_ERROR", msg ?? "Failed to send ZPL over TCP.", err)
      }
    }
    let timeoutSec = max(1.0, min(timeoutMs.doubleValue / 1000.0, 30.0))
    queue.asyncAfter(deadline: .now() + timeoutSec) {
      finish(false, "Timed out connecting to printer \\(cleanHost):\\(port.intValue).", nil)
    }
    connection.stateUpdateHandler = { state in
      switch state {
      case .ready:
        connection.send(content: payload, completion: .contentProcessed { sendErr in
          if let sendErr = sendErr {
            finish(false, sendErr.localizedDescription, sendErr)
          } else {
            finish(true, nil, nil)
          }
        })
      case .failed(let err):
        finish(false, err.localizedDescription, err)
      default:
        break
      }
    }
    connection.start(queue: queue)
  }

  @objc(listPairedBluetoothPrinters:rejecter:)
  func listPairedBluetoothPrinters(
    _ resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    let accessories = EAAccessoryManager.shared().connectedAccessories
    let result: [[String: String]] = accessories.map { acc in
      [
        "name": acc.name.isEmpty ? acc.modelNumber : acc.name,
        "address": acc.serialNumber.isEmpty ? String(acc.connectionID) : acc.serialNumber,
      ]
    }
    resolve(result)
  }

  @objc(sendZplBluetooth:zpl:resolver:rejecter:)
  func sendZplBluetooth(
    _ address: String,
    zpl: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    let accessories = EAAccessoryManager.shared().connectedAccessories
    guard let target = accessories.first(where: {
      $0.serialNumber == address || String($0.connectionID) == address || $0.name == address
    }) else {
      reject("PRINTER_BT_NOT_FOUND", "Paired MFi Bluetooth printer not found: \\(address)", nil)
      return
    }
    guard let proto = target.protocolStrings.first,
          let session = EASession(accessory: target, forProtocol: proto),
          let output = session.outputStream,
          let payload = zpl.data(using: .utf8) else {
      reject("PRINTER_BT_SESSION", "Could not open Bluetooth stream for printer.", nil)
      return
    }
    output.open()
    defer { output.close() }
    let written = payload.withUnsafeBytes { rawBuf -> Int in
      guard let ptr = rawBuf.bindMemory(to: UInt8.self).baseAddress else { return -1 }
      return output.write(ptr, maxLength: payload.count)
    }
    if written > 0 {
      // Bluetooth stream write is transport handoff only; no printer acknowledgement was read.
      resolve(["sent": true, "acknowledged": false])
    } else {
      reject("PRINTER_BT_WRITE", "Failed to write ZPL bytes to Bluetooth printer.", nil)
    }
  }
}
`
}

/** Generates the Objective-C React Native bridge file (`E1IosEnterpriseModule.m`). */
export function buildIosEnterpriseBridgeM(): string {
  return `#import <React/RCTBridgeModule.h>

@interface RCT_EXTERN_MODULE(E1ManagedConfig, NSObject)
RCT_EXTERN_METHOD(getConfiguration:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
@end

@interface RCT_EXTERN_MODULE(E1LabelPrinter, NSObject)
RCT_EXTERN_METHOD(sendZplTcp:(NSString *)host
                  port:(nonnull NSNumber *)port
                  zpl:(NSString *)zpl
                  timeoutMs:(nonnull NSNumber *)timeoutMs
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(listPairedBluetoothPrinters:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(sendZplBluetooth:(NSString *)address
                  zpl:(NSString *)zpl
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
@end
`
}

/** Expo Config Plugin adding iOS Managed AppConfig, ZPL printing, and MFi/Local Network plist keys. */
export const withE1IosEnterprise: ConfigPlugin<E1IosEnterprisePluginOptions> = (config) => {
  const withPlist = withInfoPlist(config, (result) => {
    const plist = result.modResults
    plist.NSLocalNetworkUsageDescription =
      plist.NSLocalNetworkUsageDescription ??
      'Connect to local TCP (:9100) Zebra ZPL label printers on your warehouse network.'
    plist.NSBluetoothAlwaysUsageDescription =
      plist.NSBluetoothAlwaysUsageDescription ??
      'Connect to paired Bluetooth Zebra/Honeywell mobile label printers.'
    plist.NSFaceIDUsageDescription =
      plist.NSFaceIDUsageDescription ?? 'Unlock your JD Edwards shift session quickly with Face ID.'
    const existingProtos = Array.isArray(plist.UISupportedExternalAccessoryProtocols)
      ? plist.UISupportedExternalAccessoryProtocols
      : []
    if (!existingProtos.includes('com.zebra.rawport')) {
      plist.UISupportedExternalAccessoryProtocols = [...existingProtos, 'com.zebra.rawport']
    }
    return result
  })

  return withDangerousMod(withPlist, [
    'ios',
    async (result) => {
      const targetDir = join(
        result.modRequest.platformProjectRoot,
        result.modRequest.projectName ?? 'E1Player',
        'E1Enterprise',
      )
      await mkdir(targetDir, { recursive: true })
      await writeFile(
        join(targetDir, 'E1IosEnterpriseModule.swift'),
        buildIosEnterpriseModuleSwift(),
        'utf8',
      )
      await writeFile(
        join(targetDir, 'E1IosEnterpriseModule.m'),
        buildIosEnterpriseBridgeM(),
        'utf8',
      )
      return result
    },
  ])
}
