import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import {
  IOSConfig,
  withDangerousMod,
  withInfoPlist,
  withXcodeProject,
  type ConfigPlugin,
} from 'expo/config-plugins'

// Expo Config Plugin providing iOS Enterprise native module parity with Android:
// 1. `E1ManagedConfig` reading `UserDefaults.standard.dictionary(forKey: "com.apple.configuration.managed")`
//    (Microsoft Intune, Jamf Pro, Workspace ONE MDM AppConfig).
// 2. `E1LabelPrinter` sending raw Zebra ZPL over TCP :9100 (`Network.framework`) and paired Bluetooth
//    accessory streams (`ExternalAccessory` / `CoreBluetooth`).

export interface E1IosEnterprisePluginOptions {
  readonly bundleIdentifier: string
}

const ACCESSORY_WRITE_SWIFT = `// All stream callbacks and the deadline run on the main run loop. The deadline
// retains this delegate (and its session) until the job settles.
private final class AccessoryWrite: NSObject, StreamDelegate {
  let session: EASession
  let output: OutputStream
  let payload: Data
  let resolve: RCTPromiseResolveBlock
  let reject: RCTPromiseRejectBlock
  var offset = 0
  var timer: Timer?

  init(_ session: EASession, _ output: OutputStream, _ payload: Data,
       _ resolve: @escaping RCTPromiseResolveBlock, _ reject: @escaping RCTPromiseRejectBlock) {
    self.session = session
    self.output = output
    self.payload = payload
    self.resolve = resolve
    self.reject = reject
  }

  func start() {
    timer = Timer.scheduledTimer(withTimeInterval: 5, repeats: false) { _ in self.finish(false) }
    output.delegate = self
    output.schedule(in: .main, forMode: .default)
    output.open()
  }

  func stream(_ stream: Stream, handle event: Stream.Event) {
    guard timer != nil else { return }
    switch event {
    case .hasSpaceAvailable:
      let written = payload.withUnsafeBytes { raw -> Int in
        guard let ptr = raw.bindMemory(to: UInt8.self).baseAddress else { return -1 }
        return output.write(ptr.advanced(by: offset), maxLength: min(1024, payload.count - offset))
      }
      guard written > 0 else { finish(false); return }
      offset += written
      if offset == payload.count { finish(true) }
    case .errorOccurred, .endEncountered:
      finish(false)
    default:
      break
    }
  }

  private func finish(_ complete: Bool) {
    guard let timer = timer else { return }
    self.timer = nil
    timer.invalidate()
    output.delegate = nil
    output.close()
    output.remove(from: .main, forMode: .default)
    if complete {
      resolve(["sent": true, "acknowledged": false])
    } else {
      reject("PRINTER_BT_INCOMPLETE", "Could not complete the Bluetooth label write.", nil)
    }
  }
}`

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

${ACCESSORY_WRITE_SWIFT}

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

  private func identifier(_ accessory: EAAccessory) -> String {
    let serial = accessory.serialNumber.trimmingCharacters(in: .whitespacesAndNewlines)
    return serial.isEmpty ? String(accessory.connectionID) : serial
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
        "address": identifier(acc),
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
    let matches = accessories.filter { identifier($0) == address }
    guard matches.count == 1, let target = matches.first else {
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
    DispatchQueue.main.async {
      AccessoryWrite(session, output, payload, resolve, reject).start()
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

export const IOS_ENTERPRISE_SOURCE_FILES: readonly string[] = [
  'E1Enterprise/E1IosEnterpriseModule.swift',
  'E1Enterprise/E1IosEnterpriseModule.m',
]

export interface XcodeProjectLike {
  hasFile(filepath: string): boolean
}

type AddSourceFileFn = (opts: {
  readonly filepath: string
  readonly groupName: string
  readonly project: XcodeProjectLike
}) => XcodeProjectLike

/**
 * Adds the generated iOS Enterprise Swift and Objective-C bridge files to the Xcode project's
 * PBXGroup and Sources build phase so `xcodebuild` actually compiles and links them.
 */
export function linkIosEnterpriseSourcesInXcodeProject<T extends XcodeProjectLike>(
  project: T,
  projectName: string,
  addSourceFile?: AddSourceFileFn,
): T {
  const groupName = `${projectName}/E1Enterprise`
  const adder: AddSourceFileFn =
    addSourceFile ?? (IOSConfig.XcodeUtils.addBuildSourceFileToGroup as unknown as AddSourceFileFn)
  let updated: XcodeProjectLike = project
  for (const relativeFile of IOS_ENTERPRISE_SOURCE_FILES) {
    const filepath = `${projectName}/${relativeFile}`
    if (!updated.hasFile(filepath)) {
      updated = adder({
        filepath,
        groupName,
        project: updated,
      })
    }
  }
  return updated as T
}

/** Expo Config Plugin adding iOS Managed AppConfig, ZPL printing, MFi/Local Network plist keys, and Xcode build linkage. */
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

  const withWrittenSources = withDangerousMod(withPlist, [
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

  return withXcodeProject(withWrittenSources, (result) => {
    const projectName = result.modRequest.projectName ?? 'E1Player'
    const current = result.modResults as unknown as XcodeProjectLike
    linkIosEnterpriseSourcesInXcodeProject(current, projectName)
    return result
  })
}
