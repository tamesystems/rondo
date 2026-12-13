import { describe, expect, it, vi } from 'vite-plus/test'

import {
  createAudioHapticFeedback,
  createOperatorFeedback,
  DEFAULT_ERROR_VIBRATION_PATTERN,
  type AudioPlayerLike,
} from './index.ts'

describe('operator feedback controllers', () => {
  it('composes channels best-effort, swallows errors, and blocks post-dispose triggers', async () => {
    const seen: string[] = []
    const disposeSpy = vi.fn()
    const speakSpy = vi.fn()
    const feedback = createOperatorFeedback({
      channels: [
        {
          trigger: async () => {
            throw new Error('audio fault')
          },
        },
        {
          trigger: (kind) => {
            seen.push(kind)
          },
          dispose: disposeSpy,
        },
      ],
      speak: speakSpy,
    })

    await feedback.trigger('success')
    feedback.speak?.('Confirmed')
    expect(seen).toEqual(['success'])
    expect(speakSpy).toHaveBeenCalledWith('Confirmed')

    feedback.dispose()
    expect(disposeSpy).toHaveBeenCalledOnce()

    await feedback.trigger('error')
    feedback.speak?.('Ignored')
    expect(seen).toEqual(['success'])
    expect(speakSpy).toHaveBeenCalledOnce()
  })

  it('caches audio players, sets native audio mode once, triggers haptics, and cleans up on dispose', async () => {
    const players: Array<{
      readonly source: number
      readonly play: ReturnType<typeof vi.fn>
      readonly remove: ReturnType<typeof vi.fn>
      readonly seekTo: ReturnType<typeof vi.fn>
    }> = []
    const setAudioModeAsync = vi.fn(async () => {})
    const createAudioPlayer = vi.fn((source: number): AudioPlayerLike => {
      const player = {
        source,
        play: vi.fn(),
        remove: vi.fn(),
        seekTo: vi.fn(async () => {}),
      }
      players.push(player)
      return player
    })
    const notificationAsync = vi.fn(async () => {})
    const vibrate = vi.fn()

    const feedback = createAudioHapticFeedback({
      isNativePlatform: () => true,
      sources: { error: 101, success: 202 },
      loadAudio: async () => ({ createAudioPlayer, setAudioModeAsync }),
      loadHaptics: async () => ({
        NotificationFeedbackType: { Error: 'error', Success: 'success' },
        notificationAsync,
      }),
      vibrate,
    })

    await feedback.trigger('error')
    await feedback.trigger('error')
    await feedback.trigger('success')

    expect(setAudioModeAsync).toHaveBeenCalledOnce()
    expect(setAudioModeAsync).toHaveBeenCalledWith({
      interruptionMode: 'mixWithOthers',
      playsInSilentMode: true,
    })
    expect(createAudioPlayer).toHaveBeenCalledTimes(2)
    expect(players[0]?.source).toBe(101)
    expect(players[0]?.seekTo).toHaveBeenCalledTimes(2)
    expect(players[0]?.play).toHaveBeenCalledTimes(2)
    expect(players[1]?.source).toBe(202)
    expect(players[1]?.play).toHaveBeenCalledOnce()
    expect(notificationAsync.mock.calls).toEqual([['error'], ['error'], ['success']])
    expect(vibrate).not.toHaveBeenCalled()

    feedback.dispose()
    expect(players[0]?.remove).toHaveBeenCalledOnce()
    expect(players[1]?.remove).toHaveBeenCalledOnce()

    await feedback.trigger('error')
    expect(players[0]?.play).toHaveBeenCalledTimes(2)
  })

  it('falls back to error vibration pattern on native haptics failure and skips haptics on web', async () => {
    const vibrate = vi.fn()
    const feedback = createAudioHapticFeedback({
      isNativePlatform: () => true,
      sources: { error: 'err', success: 'ok' },
      loadAudio: async () => {
        throw new Error('no audio')
      },
      loadHaptics: async () => ({
        NotificationFeedbackType: { Error: 'error', Success: 'success' },
        notificationAsync: async () => {
          throw new Error('no haptic motor')
        },
      }),
      vibrate,
    })

    await feedback.trigger('error')
    await feedback.trigger('success')
    expect(vibrate).toHaveBeenCalledOnce()
    expect(vibrate).toHaveBeenCalledWith(DEFAULT_ERROR_VIBRATION_PATTERN)

    const webNotification = vi.fn(async () => {})
    const webFeedback = createAudioHapticFeedback({
      isNativePlatform: () => false,
      sources: { error: 'err', success: 'ok' },
      loadAudio: async () => {
        throw new Error('autoplay blocked')
      },
      loadHaptics: async () => ({
        NotificationFeedbackType: { Error: 'error', Success: 'success' },
        notificationAsync: webNotification,
      }),
      vibrate,
    })

    await expect(webFeedback.trigger('error')).resolves.toBeUndefined()
    expect(webNotification).not.toHaveBeenCalled()
    expect(vibrate).toHaveBeenCalledOnce()
  })
})
