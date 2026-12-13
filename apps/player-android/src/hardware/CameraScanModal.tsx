/** @jsxImportSource react */
import { useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'

import type { BarcodeScanningResult, CameraViewProps } from 'expo-camera'

import {
  FullWidthActions,
  handheldMetrics as m,
  NativeButton,
  NativeText,
  nativeTokens,
  Notice,
  TaskSheet,
} from '@tamesystems/rondo-ui-native'

export const INDUSTRIAL_BARCODE_TYPES = [
  'code128',
  'code39',
  'code93',
  'ean13',
  'ean8',
  'upc_a',
  'upc_e',
  'itf14',
  'qr',
  'datamatrix',
  'pdf417',
] as const

export interface CameraScanModalProps {
  readonly open: boolean
  readonly onScanned: (barcode: string, symbology?: string) => void
  readonly onClose: () => void
  /** Optional custom camera viewfinder renderer for tests or simulators. */
  readonly renderCamera?:
    | ((onResult: (barcode: string, symbology?: string) => void) => ReactNode)
    | undefined
}

interface LoadedCameraModule {
  readonly CameraView: ComponentType<CameraViewProps>
  readonly requestPermission: () => Promise<boolean>
}

async function loadExpoCameraModule(): Promise<{
  readonly mod: LoadedCameraModule
  readonly granted: boolean
}> {
  const expoCamera = await import('expo-camera')
  const current = await expoCamera.Camera.getCameraPermissionsAsync()
  return {
    mod: {
      CameraView: expoCamera.CameraView,
      requestPermission: async () => {
        const res = await expoCamera.Camera.requestCameraPermissionsAsync()
        return res.granted
      },
    },
    granted: current.granted,
  }
}

/**
 * Software camera barcode scanner modal (`expo-camera`) serving as a fallback for
 * non-rugged Android/iOS devices or when a hardware laser imager is unavailable.
 * Lazily loads `expo-camera` only when opened so rugged Zebra/Honeywell boot stays instant.
 */
export function CameraScanModal({ open, onScanned, onClose, renderCamera }: CameraScanModalProps) {
  const [cameraMod, setCameraMod] = useState<LoadedCameraModule | undefined>(undefined)
  const [permissionGranted, setPermissionGranted] = useState(false)
  const [torchOn, setTorchOn] = useState(false)
  const [lastError, setLastError] = useState<string | undefined>(undefined)
  const lockedRef = useRef(false)

  useEffect(() => {
    if (open) {
      lockedRef.current = false
    }
    if (!open || renderCamera !== undefined) {
      return undefined
    }
    let cancelled = false
    void loadExpoCameraModule()
      .then(({ mod, granted }) => {
        if (!cancelled) {
          setCameraMod(mod)
          setPermissionGranted(granted)
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setLastError(err instanceof Error ? err.message : 'Camera scanner is unavailable.')
        }
      })
    return () => {
      cancelled = true
    }
  }, [open, renderCamera])

  const deliverScan = (raw: string, symbology?: string) => {
    const clean = raw.trim()
    if (clean === '' || lockedRef.current) {
      return
    }
    lockedRef.current = true
    onScanned(clean, symbology)
    onClose()
  }

  const handleClose = () => {
    lockedRef.current = false
    setTorchOn(false)
    setLastError(undefined)
    onClose()
  }

  const handleBarcodeResult = (result: BarcodeScanningResult) => {
    deliverScan(result.data, result.type)
  }

  const granted = renderCamera !== undefined || permissionGranted
  const CameraViewComp = cameraMod?.CameraView
  let viewfinderBody: ReactNode = <NativeText variant="meta">Starting camera…</NativeText>
  if (renderCamera !== undefined) {
    viewfinderBody = renderCamera(deliverScan)
  } else if (CameraViewComp !== undefined) {
    viewfinderBody = (
      <CameraViewComp
        barcodeScannerSettings={{ barcodeTypes: [...INDUSTRIAL_BARCODE_TYPES] }}
        enableTorch={torchOn}
        facing="back"
        onBarcodeScanned={handleBarcodeResult}
        style={styles.viewfinder}
      />
    )
  }

  return (
    <TaskSheet
      onClose={handleClose}
      open={open}
      subtitle="Point the rear camera at a barcode, lot tag, or QR label."
      testID="camera-scan-modal"
      title="Scan Barcode with Camera"
    >
      {lastError ? (
        <Notice message={lastError} testID="camera-scan-error" title="Camera error" tone="danger" />
      ) : null}
      {!granted ? (
        <View style={styles.permissionBox}>
          <NativeText variant="body">
            Camera access is needed to scan barcodes on devices without a hardware laser imager.
          </NativeText>
          <FullWidthActions>
            <NativeButton
              fullWidth
              label="Allow Camera Access"
              onPress={() => {
                if (cameraMod === undefined) {
                  return
                }
                void cameraMod
                  .requestPermission()
                  .then((ok) => setPermissionGranted(ok))
                  .catch((err: unknown) => {
                    setLastError(
                      err instanceof Error ? err.message : 'Could not request camera access.',
                    )
                  })
              }}
              testID="camera-scan-allow"
              variant="filled"
            />
          </FullWidthActions>
        </View>
      ) : (
        <View style={styles.viewfinderWrap} testID="camera-scan-viewfinder">
          {viewfinderBody}
          <View pointerEvents="none" style={styles.reticleOverlay} testID="camera-scan-reticle">
            <View style={styles.reticleBox}>
              <View style={[styles.reticleCorner, styles.cornerTl]} />
              <View style={[styles.reticleCorner, styles.cornerTr]} />
              <View style={[styles.reticleCorner, styles.cornerBl]} />
              <View style={[styles.reticleCorner, styles.cornerBr]} />
            </View>
          </View>
        </View>
      )}
      <FullWidthActions>
        {granted ? (
          <NativeButton
            fullWidth
            label={torchOn ? 'Flashlight On' : 'Flashlight Off'}
            onPress={() => setTorchOn((prev) => !prev)}
            testID="camera-scan-torch"
            variant={torchOn ? 'filled' : 'tonal'}
          />
        ) : null}
        <NativeButton
          fullWidth
          label="Cancel"
          onPress={handleClose}
          testID="camera-scan-cancel"
          variant="tonal"
        />
      </FullWidthActions>
    </TaskSheet>
  )
}

const styles = StyleSheet.create({
  permissionBox: {
    gap: m.space3,
  },
  viewfinderWrap: {
    height: 280,
    borderRadius: m.radiusLg,
    overflow: 'hidden',
    position: 'relative',
  },
  viewfinder: {
    flex: 1,
  },
  reticleOverlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  reticleBox: {
    width: 220,
    height: 120,
    position: 'relative',
  },
  reticleCorner: {
    position: 'absolute',
    width: 24,
    height: 24,
    borderColor: nativeTokens['core.bg.content'],
  },
  cornerTl: {
    top: 0,
    left: 0,
    borderTopWidth: 3,
    borderLeftWidth: 3,
  },
  cornerTr: {
    top: 0,
    right: 0,
    borderTopWidth: 3,
    borderRightWidth: 3,
  },
  cornerBl: {
    bottom: 0,
    left: 0,
    borderBottomWidth: 3,
    borderLeftWidth: 3,
  },
  cornerBr: {
    bottom: 0,
    right: 0,
    borderBottomWidth: 3,
    borderRightWidth: 3,
  },
})
