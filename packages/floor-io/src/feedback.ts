import type { OperatorFeedback, OperatorFeedbackKind } from './ports.ts'

/**
 * Standard industrial double-pulse vibration cadence (`ms`) for error feedback when native
 * haptics are unavailable or fail.
 *
 * @public
 */
export const DEFAULT_ERROR_VIBRATION_PATTERN: readonly [0, 400, 150, 400] = [0, 400, 150, 400]

/**
 * Lifecycle-managed `OperatorFeedback` with explicit `dispose()` cleanup and an awaitable
 * `trigger(kind)` method for deterministic tests.
 *
 * @public
 */
export interface DisposableOperatorFeedback extends OperatorFeedback {
  readonly dispose: () => void
  readonly trigger: (kind: OperatorFeedbackKind) => Promise<void>
}

/**
 * Pluggable best-effort feedback channel composed by `createOperatorFeedback`.
 *
 * @public
 */
export interface OperatorFeedbackChannel {
  readonly trigger: (kind: OperatorFeedbackKind) => void | Promise<void>
  readonly dispose?: (() => void) | undefined
}

/**
 * Options for `createOperatorFeedback`.
 *
 * @public
 */
export interface OperatorFeedbackOptions {
  readonly channels: readonly OperatorFeedbackChannel[]
  readonly speak?: ((text: string) => void) | undefined
}

/**
 * Structural audio player interface compatible with `expo-audio`'s `AudioPlayer` and custom
 * platform audio adapters.
 *
 * @public
 */
export interface AudioPlayerLike {
  seekTo(seconds: number): Promise<void>
  play(): void
  remove(): void
}

/**
 * Structural audio module interface compatible with lazy-loaded `expo-audio`.
 *
 * @public
 */
export interface AudioModuleLike<SoundSource = unknown> {
  createAudioPlayer(source: SoundSource): AudioPlayerLike
  setAudioModeAsync(mode: {
    readonly interruptionMode: 'mixWithOthers'
    readonly playsInSilentMode: boolean
  }): Promise<void>
}

/**
 * Structural haptics module interface compatible with lazy-loaded `expo-haptics`.
 *
 * @public
 */
export interface HapticsModuleLike<FeedbackType = unknown> {
  readonly NotificationFeedbackType: {
    readonly Error: FeedbackType
    readonly Success: FeedbackType
  }
  notificationAsync(type: FeedbackType): Promise<void>
}

/**
 * Options for `createAudioHapticFeedback`.
 *
 * @public
 */
export interface AudioHapticFeedbackOptions<SoundSource = unknown, HapticType = unknown> {
  /** Returns `true` when running on a native mobile OS (`android` / `ios`) with hardware haptics. */
  readonly isNativePlatform: () => boolean
  readonly sources: Readonly<Record<OperatorFeedbackKind, SoundSource>>
  readonly loadAudio: () => Promise<AudioModuleLike<SoundSource>>
  readonly loadHaptics: () => Promise<HapticsModuleLike<HapticType>>
  readonly vibrate?: ((pattern: readonly number[]) => void) | undefined
  readonly errorVibrationPattern?: readonly number[] | undefined
  readonly speak?: ((text: string) => void) | undefined
}

/**
 * Creates a best-effort, disposal-safe `DisposableOperatorFeedback` from one or more channels.
 * Channel errors are swallowed so audio, haptic, or LED faults never interrupt an operator workflow.
 *
 * @public
 */
export function createOperatorFeedback(
  options: OperatorFeedbackOptions,
): DisposableOperatorFeedback {
  let disposed = false

  const trigger = async (kind: OperatorFeedbackKind): Promise<void> => {
    if (disposed) {
      return
    }
    await Promise.all(
      options.channels.map(async (channel) => {
        if (disposed) {
          return
        }
        try {
          await channel.trigger(kind)
        } catch {
          // Best-effort hardware feedback must never interrupt a workflow step.
        }
      }),
    )
  }

  return {
    notify(kind) {
      void trigger(kind)
    },
    ...(options.speak !== undefined
      ? {
          speak(text: string): void {
            if (disposed) {
              return
            }
            try {
              options.speak?.(text)
            } catch {
              // Best-effort speech feedback.
            }
          },
        }
      : {}),
    trigger,
    dispose() {
      disposed = true
      for (const channel of options.channels) {
        try {
          channel.dispose?.()
        } catch {
          // Ignore teardown errors.
        }
      }
    },
  }
}

/**
 * Creates a cached audio + native haptics (+ error vibration fallback) `DisposableOperatorFeedback`.
 * Lazily loads platform modules on first use, configures silent-mode playback once on native
 * platforms, reuses one `AudioPlayerLike` per feedback kind, and guards every async boundary
 * against post-`dispose()` races.
 *
 * @public
 */
export function createAudioHapticFeedback<SoundSource = unknown, HapticType = unknown>(
  options: AudioHapticFeedbackOptions<SoundSource, HapticType>,
): DisposableOperatorFeedback {
  let disposed = false
  let audioModule: Promise<AudioModuleLike<SoundSource>> | undefined
  let hapticsModule: Promise<HapticsModuleLike<HapticType>> | undefined
  let audioModeReady: Promise<void> | undefined
  const players = new Map<OperatorFeedbackKind, AudioPlayerLike>()
  const errorPattern = options.errorVibrationPattern ?? DEFAULT_ERROR_VIBRATION_PATTERN

  const audioChannel: OperatorFeedbackChannel = {
    async trigger(kind) {
      if (disposed) {
        return
      }
      audioModule ??= options.loadAudio()
      const audio = await audioModule
      if (disposed) {
        return
      }
      if (audioModeReady === undefined && options.isNativePlatform()) {
        audioModeReady = audio
          .setAudioModeAsync({ interruptionMode: 'mixWithOthers', playsInSilentMode: true })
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
        player = audio.createAudioPlayer(options.sources[kind])
        players.set(kind, player)
      }
      await player.seekTo(0).catch(() => undefined)
      if (!disposed) {
        player.play()
      }
    },
    dispose() {
      disposed = true
      for (const player of players.values()) {
        try {
          player.remove()
        } catch {
          // Ignore cleanup errors during teardown.
        }
      }
      players.clear()
    },
  }

  const hapticsChannel: OperatorFeedbackChannel = {
    async trigger(kind) {
      if (disposed || !options.isNativePlatform()) {
        return
      }
      try {
        hapticsModule ??= options.loadHaptics()
        const haptics = await hapticsModule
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
          options.vibrate?.(errorPattern)
        }
      }
    },
  }

  return createOperatorFeedback({
    channels: [audioChannel, hapticsChannel],
    speak: options.speak,
  })
}
