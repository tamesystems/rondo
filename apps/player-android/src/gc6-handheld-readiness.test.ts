import { DeviceEventEmitter, Platform } from 'react-native'
import { describe, expect, it, vi } from 'vite-plus/test'

import {
  DEFAULT_ZEBRA_DATAWEDGE_ACTION,
  parseZebraHostStatusReply,
  provisionZebraDataWedgeProfile,
} from '@tamesystems/floor-native'
import type { StackStorage } from '@tamesystems/rondo-stacks/core'

import {
  buildConnectivityModuleKt,
  buildHardwarePackageKt,
  buildHardwareScannerModuleKt,
  buildLabelPrinterModuleKt,
  DEFAULT_HONEYWELL_ACTION,
  DEFAULT_ZEBRA_ACTION,
} from '../plugins/withE1HardwareAndMdm.ts'
import {
  IOS_ENTERPRISE_SOURCE_FILES,
  linkIosEnterpriseSourcesInXcodeProject,
} from '../plugins/withE1IosEnterprise.ts'
import {
  CONNECTIVITY_EVENT,
  probeAisReachability,
  subscribeNativeConnectivity,
} from './hardware/connectivity.ts'
import { getVoiceReadbackAvailability } from './hardware/device-bridges.ts'
import { ensureAndroidBluetoothConnectPermission } from './hardware/printer-driver.ts'
import {
  claimHoneywellScanner,
  isNativeRfidReaderAvailable,
  releaseHoneywellScanner,
} from './hardware/scanner-driver.ts'
import {
  createOfflinePhotoOutbox,
  type PhotoFileSystemAdapter,
} from './storage/offline-photo-outbox.ts'

describe('Wave GC-6 handheld pilot readiness (GC-6.1 & GC-6.2)', () => {
  it('treats HTTP 401/403/444 from same-origin AIS as online on air-gapped LANs and rejects 5xx/network errors', async () => {
    for (const status of [200, 401, 403, 444]) {
      const res = await probeAisReachability('https://ais.warehouse.local:9201/', {
        fetch: vi.fn(async (input) => {
          expect(String(input)).toBe('https://ais.warehouse.local:9201/jderest/v2/defaultconfig')
          return new Response('{}', { status })
        }),
      })
      expect(res.reachable).toBe(true)
      expect(res.statusCode).toBe(status)
    }

    const serverErr = await probeAisReachability('https://ais.warehouse.local:9201', {
      fetch: vi.fn(async () => new Response('down', { status: 503 })),
    })
    expect(serverErr.reachable).toBe(false)

    const netErr = await probeAisReachability('https://ais.warehouse.local:9201', {
      fetch: vi.fn(async () => {
        throw new Error('EHOSTUNREACH')
      }),
    })
    expect(netErr.reachable).toBe(false)

    const states: boolean[] = []
    const unsub = subscribeNativeConnectivity((online) => states.push(online), {
      aisBaseUrl: 'https://ais.warehouse.local:9201',
      nativeModule: { isConnected: async () => true },
      fetch: vi.fn(async () => new Response('', { status: 401 })),
    })
    await vi.waitFor(() => expect(states).toContain(true))
    DeviceEventEmitter.emit(CONNECTIVITY_EVENT, { connected: false })
    await vi.waitFor(() => expect(states[states.length - 1]).toBe(false))
    unsub()
  })

  it('uses dedicated Zebra scan action (never RESULT_ACTION), supports Honeywell claim/release, and includes Android 12+ Bluetooth + ~HS status ack', async () => {
    expect(DEFAULT_ZEBRA_ACTION).toBe('com.tamesystems.floor.action.SCAN')
    expect(DEFAULT_ZEBRA_DATAWEDGE_ACTION).toBe('com.tamesystems.floor.action.SCAN')
    expect(DEFAULT_ZEBRA_ACTION).not.toBe('com.symbol.datawedge.api.RESULT_ACTION')

    // Refuses provisioning if someone passes RESULT_ACTION as scan delivery action.
    const spyProvision = vi.fn(async () => true)
    expect(
      await provisionZebraDataWedgeProfile({
        intentAction: 'com.symbol.datawedge.api.RESULT_ACTION',
        nativeModule: { provisionDataWedgeProfile: spyProvision },
      }),
    ).toBe(false)
    expect(spyProvision).not.toHaveBeenCalled()

    const scannerKt = buildHardwareScannerModuleKt(
      'org.e1pages.player',
      DEFAULT_ZEBRA_ACTION,
      DEFAULT_HONEYWELL_ACTION,
    )
    expect(scannerKt).toContain('COMMAND_IDENTIFIER')
    expect(scannerKt).toContain('ACTION_CLAIM_SCANNER')
    expect(scannerKt).toContain('ACTION_RELEASE_SCANNER')
    expect(scannerKt).not.toContain('EDIT_DATA')

    const claimSpy = vi.fn(async () => true)
    const releaseSpy = vi.fn(async () => true)
    expect(
      await claimHoneywellScanner({
        profileName: 'WHSE',
        nativeModule: { claimHoneywellScanner: claimSpy, releaseHoneywellScanner: releaseSpy },
      }),
    ).toBe(true)
    expect(claimSpy).toHaveBeenCalledWith('WHSE')
    expect(
      await releaseHoneywellScanner({
        nativeModule: { claimHoneywellScanner: claimSpy, releaseHoneywellScanner: releaseSpy },
      }),
    ).toBe(true)
    expect(releaseSpy).toHaveBeenCalledOnce()

    const printerKt = buildLabelPrinterModuleKt('org.e1pages.player')
    expect(printerKt).toContain('Manifest.permission.BLUETOOTH_CONNECT')
    expect(printerKt).toContain('queryZebraHostStatus')
    expect(printerKt).toContain('~HS')

    const connectivityKt = buildConnectivityModuleKt('org.e1pages.player')
    expect(connectivityKt).toContain('ConnectivityManager')
    expect(connectivityKt).not.toContain(
      'hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)',
    )

    const pkgKt = buildHardwarePackageKt('org.e1pages.player')
    expect(pkgKt).toContain('E1ConnectivityModule(reactContext)')

    // Zebra ~HS host status parsing: ready vs paper-out / head-open / empty timeout.
    const readyReply =
      '\u0002030,0,0,0124,000,0,0,0,000,0,0,0\u0003\u0002000,0,0,0,1,2,4,0,00000000,1,000\u0003'
    expect(parseZebraHostStatusReply(readyReply)).toEqual({ acknowledged: true })

    const paperOutReply =
      '\u0002030,1,0,0124,000,0,0,0,000,0,0,0\u0003\u0002000,0,1,0,1,2,4,0,00000000,1,000\u0003'
    const faulted = parseZebraHostStatusReply(paperOutReply)
    expect(faulted.acknowledged).toBe(false)
    expect(faulted.fault).toContain('paper out')
    expect(faulted.fault).toContain('printhead open')

    expect(parseZebraHostStatusReply('').acknowledged).toBe(false)

    // Android 12+ runtime Bluetooth permission helper.
    const origOs = Platform.OS
    const origVer = Platform.Version
    Object.defineProperty(Platform, 'OS', { value: 'android', configurable: true })
    Object.defineProperty(Platform, 'Version', { value: 33, configurable: true })
    try {
      expect(await ensureAndroidBluetoothConnectPermission(async () => 'granted')).toBe(true)
      expect(await ensureAndroidBluetoothConnectPermission(async () => 'denied')).toBe(false)
    } finally {
      Object.defineProperty(Platform, 'OS', { value: origOs, configurable: true })
      Object.defineProperty(Platform, 'Version', { value: origVer, configurable: true })
    }
  })

  it('persists F00165 photos in a content-addressed filesystem outbox and verifies SHA-256 on drain', async () => {
    const kv = new Map<string, string>()
    const storage: StackStorage = {
      getItem: async (k) => kv.get(k) ?? null,
      setItem: async (k, v) => {
        kv.set(k, v)
      },
      removeItem: async (k) => {
        kv.delete(k)
      },
    }
    const files = new Map<string, Uint8Array>()
    const fs: PhotoFileSystemAdapter = {
      writeBytes: async (sha256, bytes) => {
        const uri = `file:///outbox/${sha256}.bin`
        files.set(uri, new Uint8Array(bytes))
        return uri
      },
      readBytes: async (uri) => files.get(uri),
      deleteFile: async (uri) => {
        files.delete(uri)
      },
    }

    const outbox = createOfflinePhotoOutbox({
      storage: () => storage,
      fs,
      now: () => 1700000000000,
    })
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4])
    const entry = await outbox.enqueue({
      fileName: 'damage-01.jpg',
      mimeType: 'image/jpeg',
      bytes,
      moStructure: 'GT4311',
      moKey: ['4001', 'OP', '00001'],
    })

    expect(entry.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(entry.fileUri).toBe(`file:///outbox/${entry.sha256}.bin`)
    // Metadata in SQLite contains no raw base64 payload.
    expect(kv.get('e1_player_photo_outbox_v1')).not.toContain('/9j/')

    // Offline drain leaves item queued.
    const offlineDrain = await outbox.drain({
      isOnline: false,
      upload: vi.fn(async () => ({ ok: true })),
    })
    expect(offlineDrain).toEqual({ uploaded: 0, failed: 0, remaining: 1 })

    // Tampered local file fails SHA-256 verification cleanly.
    files.set(entry.fileUri, new Uint8Array([0, 0, 0]))
    const corruptDrain = await outbox.drain({
      isOnline: true,
      upload: vi.fn(async () => ({ ok: true })),
    })
    expect(corruptDrain).toEqual({ uploaded: 0, failed: 1, remaining: 1 })

    // Restore valid bytes and drain online -> uploads and deletes local file.
    files.set(entry.fileUri, bytes)
    const uploadSpy = vi.fn(async () => ({ ok: true }))
    const onlineDrain = await outbox.drain({ isOnline: true, upload: uploadSpy })
    expect(onlineDrain).toEqual({ uploaded: 1, failed: 0, remaining: 0 })
    expect(uploadSpy).toHaveBeenCalledOnce()
    expect(files.has(entry.fileUri)).toBe(false)
    expect(await outbox.purgeUploaded()).toBe(1)

    // P0 #6a: Two attachments with identical bytes share a SHA-256 URI; first upload MUST NOT
    // delete the file before the second attachment finishes uploading.
    const sessionA = {
      userId: 'OP1',
      environment: 'JDV920',
      targetIdentity: 'https://ais-a/jderest',
    }
    const dupA = await outbox.enqueue({
      fileName: 'dup-1.jpg',
      mimeType: 'image/jpeg',
      bytes,
      moStructure: 'GT4311',
      moKey: ['4001', 'OP', '00001'],
      sessionIdentity: sessionA,
    })
    const dupB = await outbox.enqueue({
      fileName: 'dup-2.jpg',
      mimeType: 'image/jpeg',
      bytes,
      moStructure: 'GT4311',
      moKey: ['4002', 'OP', '00001'],
      sessionIdentity: sessionA,
    })
    expect(dupA.fileUri).toBe(dupB.fileUri)

    // P0 #6b: Draining under a different JDE user/environment MUST NOT replay sessionA's photos.
    const wrongSessionSpy = vi.fn(async () => ({ ok: true }))
    const wrongDrain = await outbox.drain({
      isOnline: true,
      currentSessionIdentity: {
        userId: 'OP2',
        environment: 'JPD920',
        targetIdentity: 'https://ais-b/jderest',
      },
      upload: wrongSessionSpy,
    })
    expect(wrongDrain).toEqual({ uploaded: 0, failed: 0, remaining: 2, skippedWrongSession: 2 })
    expect(wrongSessionSpy).not.toHaveBeenCalled()

    // Draining under matching sessionA uploads BOTH identical-byte entries, deleting file only after last ref.
    const dupUploadSpy = vi.fn(async () => ({ ok: true }))
    const dupDrain = await outbox.drain({
      isOnline: true,
      currentSessionIdentity: sessionA,
      upload: dupUploadSpy,
    })
    expect(dupDrain).toEqual({ uploaded: 2, failed: 0, remaining: 0 })
    expect(dupUploadSpy).toHaveBeenCalledTimes(2)
    expect(files.has(dupA.fileUri)).toBe(false)

    // Round 4 P1-7: Confirmed upload persists a durable per-entry marker so even if index
    // persistence fails AND the module/process reloads, the confirmed photo is NOT re-uploaded.
    let failIndexWrites = false
    const durableMap = new Map<string, string>()
    const flakyIndexStorage = {
      getItem: (k: string) => durableMap.get(k) ?? null,
      setItem: (k: string, v: string) => {
        if (failIndexWrites && k === 'e1_player_photo_outbox_v1') {
          throw new Error('Simulated index save failure')
        }
        durableMap.set(k, v)
      },
      removeItem: (k: string) => {
        durableMap.delete(k)
      },
    }
    const restartFs = {
      writeBytes: async (sha: string, bytes: Uint8Array) => {
        const uri = `file:///restart/${sha}.bin`
        files.set(uri, new Uint8Array(bytes))
        return uri
      },
      readBytes: async (uri: string) => files.get(uri),
      deleteFile: async (uri: string) => {
        files.delete(uri)
      },
    }
    const preRestartOutbox = createOfflinePhotoOutbox({
      storage: () => flakyIndexStorage,
      fs: restartFs,
    })
    await preRestartOutbox.enqueue({
      fileName: 'restart-photo.jpg',
      mimeType: 'image/jpeg',
      bytes: new Uint8Array([9, 8, 7, 6]),
      moStructure: 'GT4801',
      moKey: ['999001'],
      sessionIdentity: sessionA,
    })
    failIndexWrites = true
    const restartUploadSpy = vi.fn(async () => ({ ok: true }))
    await expect(
      preRestartOutbox.drain({
        isOnline: true,
        currentSessionIdentity: sessionA,
        upload: restartUploadSpy,
      }),
    ).rejects.toThrow(/Simulated index save failure/)
    expect(restartUploadSpy).toHaveBeenCalledTimes(1)

    // Simulate process restart with fresh storage wrapper object over the same persisted key-value map.
    failIndexWrites = false
    const postRestartStorage = {
      getItem: (k: string) => durableMap.get(k) ?? null,
      setItem: (k: string, v: string) => {
        durableMap.set(k, v)
      },
      removeItem: (k: string) => {
        durableMap.delete(k)
      },
    }
    const postRestartOutbox = createOfflinePhotoOutbox({
      storage: () => postRestartStorage,
      fs: restartFs,
    })
    const afterRestart = await postRestartOutbox.drain({
      isOnline: true,
      currentSessionIdentity: sessionA,
      upload: restartUploadSpy,
    })
    expect(afterRestart).toEqual({ uploaded: 1, failed: 0, remaining: 0 })
    expect(restartUploadSpy).toHaveBeenCalledTimes(1)
  })

  it('reports RFID and optional voice readback availability honestly and links iOS Xcode sources', async () => {
    expect(isNativeRfidReaderAvailable({})).toBe(false)
    expect(isNativeRfidReaderAvailable({ E1RfidReader: {} })).toBe(true)

    const voice = await getVoiceReadbackAvailability(undefined)
    expect(voice.available).toBe(false)
    expect(voice.reason).toContain('expo-speech')

    // iOS Xcode project linkage adds both Swift & Obj-C files into the PBX project.
    const addedFiles: string[] = []
    const fakePbx = {
      hasFile: (path: string) => addedFiles.includes(path),
    }
    expect(IOS_ENTERPRISE_SOURCE_FILES).toEqual([
      'E1Enterprise/E1IosEnterpriseModule.swift',
      'E1Enterprise/E1IosEnterpriseModule.m',
    ])
    linkIosEnterpriseSourcesInXcodeProject(fakePbx, 'E1Player', ({ filepath, project }) => {
      addedFiles.push(filepath)
      return project
    })
    expect(addedFiles).toEqual([
      'E1Player/E1Enterprise/E1IosEnterpriseModule.swift',
      'E1Player/E1Enterprise/E1IosEnterpriseModule.m',
    ])
    // Second run is idempotent because both files are now linked.
    linkIosEnterpriseSourcesInXcodeProject(fakePbx, 'E1Player', ({ filepath, project }) => {
      addedFiles.push(filepath)
      return project
    })
    expect(addedFiles).toHaveLength(2)
  })
})
