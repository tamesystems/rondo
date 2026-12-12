import type { StackTarget } from './spec.ts'

// Single authoritative descriptor registry for every runtime target supported by E1 Pages.
// Drives Studio target toggles, viewport selection, device preview frames, and export metadata.

export type StackViewport = 'desktop' | 'handheld' | 'hmi'

export interface StackTargetDescriptor {
  readonly id: StackTarget
  readonly label: string
  readonly shortLabel: string
  readonly description: string
  readonly viewport: StackViewport
  readonly supportsDesktopShell: boolean
  readonly supportsOpcUaTags: boolean
  readonly supportsHardwareScanner: boolean
  readonly previewFrame?:
    | {
        readonly banner: string
        readonly widthPx: number
        readonly heightPx: number
      }
    | undefined
}

export const STACK_TARGET_DESCRIPTORS: Readonly<Record<StackTarget, StackTargetDescriptor>> = {
  e1: {
    id: 'e1',
    label: 'EnterpriseOne Classic Page (Desktop Web)',
    shortLabel: 'E1 Desktop',
    description: 'Static Classic Page zip uploaded to EnterpriseOne Manage Content (top.AISProxy).',
    viewport: 'desktop',
    supportsDesktopShell: true,
    supportsOpcUaTags: false,
    supportsHardwareScanner: false,
  },
  android: {
    id: 'android',
    label: 'Android Rugged Handheld (Zebra / Honeywell)',
    shortLabel: 'Android Handheld',
    description:
      'Expo / React Native handheld app with hardware barcode wedge & DataWedge/Honeywell intents.',
    viewport: 'handheld',
    supportsDesktopShell: false,
    supportsOpcUaTags: false,
    supportsHardwareScanner: true,
    previewFrame: { banner: 'ZEBRA / HONEYWELL · 360×640', widthPx: 360, heightPx: 640 },
  },
  ios: {
    id: 'ios',
    label: 'iOS (iPhone / iPad)',
    shortLabel: 'iOS Mobile',
    description:
      'Expo / React Native mobile app for iPhone and iPad with camera barcode & offline queue.',
    viewport: 'handheld',
    supportsDesktopShell: false,
    supportsOpcUaTags: false,
    supportsHardwareScanner: true,
    previewFrame: { banner: 'IOS MOBILE · 390×844', widthPx: 390, heightPx: 844 },
  },
  ignition: {
    id: 'ignition',
    label: 'Ignition Perspective HMI (Plant-Floor SCADA)',
    shortLabel: 'Ignition HMI',
    description:
      'Ignition 8.3 Perspective component with gloved-hand 52px density & live OPC-UA PLC tags.',
    viewport: 'hmi',
    supportsDesktopShell: false,
    supportsOpcUaTags: true,
    supportsHardwareScanner: true,
    previewFrame: {
      banner: 'IGNITION PERSPECTIVE HMI · 1280×800 · TOUCH 52PX',
      widthPx: 1280,
      heightPx: 800,
    },
  },
}

export const STACK_TARGET_LIST: readonly StackTargetDescriptor[] = [
  STACK_TARGET_DESCRIPTORS.e1,
  STACK_TARGET_DESCRIPTORS.android,
  STACK_TARGET_DESCRIPTORS.ios,
  STACK_TARGET_DESCRIPTORS.ignition,
]

/** Returns the authoritative descriptor for any `StackTarget`. */
export function getStackTargetDescriptor(target: StackTarget): StackTargetDescriptor {
  return STACK_TARGET_DESCRIPTORS[target]
}
