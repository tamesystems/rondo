import type { AudioPlayer } from 'expo-audio'
import { Platform, Vibration } from 'react-native'

import type { OperatorFeedback, OperatorFeedbackKind } from '@tamesystems/rondo-ui-native'

import { speakExpoText } from '../hardware/device-bridges.ts'

const ERROR_VIBRATION_PATTERN = [0, 400, 150, 400]

export type OperatorSoundAsset = number | { readonly uri: string }

export interface SoundSourceMap {
  readonly success: OperatorSoundAsset
  readonly error: OperatorSoundAsset
}

const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

function encodeBase64Bytes(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i] ?? 0
    const b1 = bytes[i + 1] ?? 0
    const b2 = bytes[i + 2] ?? 0
    const triple = (b0 << 16) | (b1 << 8) | b2
    out += BASE64_CHARS[(triple >> 18) & 0x3f]
    out += BASE64_CHARS[(triple >> 12) & 0x3f]
    out += i + 1 < bytes.length ? BASE64_CHARS[(triple >> 6) & 0x3f] : '='
    out += i + 2 < bytes.length ? BASE64_CHARS[triple & 0x3f] : '='
  }
  return out
}

/**
 * Generates a compact, valid 8-bit 8kHz mono PCM WAV data URI for crisp warehouse audio chimes
 * without requiring external binary assets.
 */
export function buildPcmWavDataUri(frequencyHz: number, durationMs: number): string {
  const sampleRate = 8000
  const numSamples = Math.max(1, Math.round((sampleRate * durationMs) / 1000))
  const totalBytes = 44 + numSamples
  const buf = new Uint8Array(totalBytes)
  const view = new DataView(buf.buffer)
  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) {
      buf[offset + i] = text.charCodeAt(i)
    }
  }
  writeAscii(0, 'RIFF')
  view.setUint32(4, 36 + numSamples, true)
  writeAscii(8, 'WAVE')
  writeAscii(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate, true)
  view.setUint16(32, 1, true)
  view.setUint16(34, 8, true)
  writeAscii(36, 'data')
  view.setUint32(40, numSamples, true)
  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate
    const env = Math.min(1, i / 40, (numSamples - i) / 40)
    const sample = Math.sin(2 * Math.PI * frequencyHz * t) * 0.65 * env
    buf[44 + i] = Math.max(0, Math.min(255, Math.round(128 + sample * 120)))
  }
  return `data:audio/wav;base64,${encodeBase64Bytes(buf)}`
}

export const DEFAULT_OPERATOR_SOUNDS: SoundSourceMap = {
  success: { uri: buildPcmWavDataUri(880, 90) },
  error: { uri: buildPcmWavDataUri(220, 180) },
}

export interface DisposableOperatorFeedback extends OperatorFeedback {
  readonly dispose: () => void
  /** Exposed for deterministic tests awaiting async audio/haptics. */
  readonly trigger: (kind: OperatorFeedbackKind) => Promise<void>
}

/**
 * Audible + haptic operator feedback for loud warehouse and plant floors.
 * All hardware calls are best-effort so audio/vibrator faults never block JDE transactions.
 */
export function createAndroidOperatorFeedback(
  soundSources: SoundSourceMap = DEFAULT_OPERATOR_SOUNDS,
): DisposableOperatorFeedback {
  let disposed = false
  let audioModeReady: Promise<void> | undefined
  const players = new Map<OperatorFeedbackKind, AudioPlayer>()

  async function playTone(kind: OperatorFeedbackKind): Promise<void> {
    if (disposed) {
      return
    }
    try {
      const audio = await import('expo-audio')
      if (disposed) {
        return
      }
      if (audioModeReady === undefined && (Platform.OS === 'android' || Platform.OS === 'ios')) {
        audioModeReady = audio
          .setAudioModeAsync({
            interruptionMode: 'mixWithOthers',
            playsInSilentMode: true,
          })
          .catch(() => undefined)
      }
      if (audioModeReady !== undefined) {
        await audioModeReady
      }
      if (disposed) {
        return
      }
      let player = players.get(kind)
      if (player === undefined) {
        player = audio.createAudioPlayer(soundSources[kind])
        players.set(kind, player)
      }
      await player.seekTo(0).catch(() => undefined)
      if (!disposed) {
        player.play()
      }
    } catch {
      // Best-effort audio playback.
    }
  }

  async function triggerHaptic(kind: OperatorFeedbackKind): Promise<void> {
    if (disposed || (Platform.OS !== 'android' && Platform.OS !== 'ios')) {
      return
    }
    try {
      const haptics = await import('expo-haptics')
      if (disposed) {
        return
      }
      await haptics.notificationAsync(
        kind === 'error'
          ? haptics.NotificationFeedbackType.Error
          : haptics.NotificationFeedbackType.Success,
      )
    } catch {
      if (!disposed && kind === 'error') {
        try {
          Vibration.vibrate(ERROR_VIBRATION_PATTERN)
        } catch {
          // Best-effort vibration fallback.
        }
      }
    }
  }

  const trigger = async (kind: OperatorFeedbackKind): Promise<void> => {
    await Promise.all([playTone(kind), triggerHaptic(kind)])
  }

  return {
    notify(kind) {
      void trigger(kind)
    },
    speak(text) {
      if (!disposed) {
        void speakExpoText(text)
      }
    },
    trigger,
    dispose() {
      disposed = true
      for (const player of players.values()) {
        try {
          player.remove()
        } catch {
          // Ignore teardown errors.
        }
      }
      players.clear()
    },
  }
}
