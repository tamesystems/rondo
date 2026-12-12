import type { AudioPlayer } from 'expo-audio'
import { Platform, Vibration } from 'react-native'

import type { OperatorFeedback, OperatorFeedbackKind } from '@tamesystems/rondo-ui-native'

import { speakExpoText } from '../hardware/device-bridges.ts'

const ERROR_VIBRATION_PATTERN = [0, 400, 150, 400]

export interface SoundSourceMap {
  readonly success: number
  readonly error: number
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
  soundSources?: SoundSourceMap,
): DisposableOperatorFeedback {
  let disposed = false
  let audioModeReady: Promise<void> | undefined
  const players = new Map<OperatorFeedbackKind, AudioPlayer>()

  async function playTone(kind: OperatorFeedbackKind): Promise<void> {
    if (disposed || soundSources === undefined) {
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
