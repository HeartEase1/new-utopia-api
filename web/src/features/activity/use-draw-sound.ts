/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as
published by the Free Software Foundation, either version 3 of the
License, or (at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program. If not, see <https://www.gnu.org/licenses/>.

For commercial licensing, please contact support@quantumnous.com
*/
import { useCallback, useRef, useState } from 'react'

const STORAGE_KEY = 'activity-draw-sound'

function readMuted() {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'off'
  } catch {
    return false
  }
}

// All effects are synthesized with WebAudio, so the build ships no audio files
// and the whole draw reacts in real time. The context is created inside the
// click that starts a draw, which satisfies autoplay policy.
export function useDrawSound() {
  const [muted, setMuted] = useState(readMuted)
  const contextRef = useRef<AudioContext | null>(null)

  const context = useCallback(() => {
    if (muted) return null
    if (!contextRef.current) {
      const Audio = window.AudioContext
      if (!Audio) return null
      contextRef.current = new Audio()
    }
    if (contextRef.current.state === 'suspended') {
      void contextRef.current.resume()
    }
    return contextRef.current
  }, [muted])

  const tone = useCallback(
    (
      audio: AudioContext,
      frequency: number,
      duration: number,
      options: {
        type?: OscillatorType
        gain?: number
        delay?: number
        slideTo?: number
      } = {}
    ) => {
      const start = audio.currentTime + (options.delay ?? 0)
      const oscillator = audio.createOscillator()
      const envelope = audio.createGain()
      oscillator.type = options.type ?? 'triangle'
      oscillator.frequency.setValueAtTime(frequency, start)
      if (options.slideTo) {
        oscillator.frequency.exponentialRampToValueAtTime(
          options.slideTo,
          start + duration
        )
      }
      envelope.gain.setValueAtTime(0.0001, start)
      envelope.gain.exponentialRampToValueAtTime(
        options.gain ?? 0.06,
        start + 0.012
      )
      envelope.gain.exponentialRampToValueAtTime(0.0001, start + duration)
      oscillator.connect(envelope).connect(audio.destination)
      oscillator.start(start)
      oscillator.stop(start + duration + 0.02)
    },
    []
  )

  // Short click for each sector the pointer passes. `edge` marks the last one.
  const tick = useCallback(
    (edge = false) => {
      const audio = context()
      if (!audio) return
      tone(audio, edge ? 1180 : 760, edge ? 0.16 : 0.045, {
        gain: edge ? 0.09 : 0.03,
      })
    },
    [context, tone]
  )

  // Rising tone that carries the suspense before the wheel stops.
  const riser = useCallback(
    (duration: number, intense: boolean) => {
      const audio = context()
      if (!audio) return
      tone(audio, intense ? 220 : 300, duration / 1000, {
        type: 'sawtooth',
        gain: intense ? 0.035 : 0.022,
        slideTo: intense ? 880 : 620,
      })
    },
    [context, tone]
  )

  // Low thud when the pointer lands.
  const impact = useCallback(
    (tier: number) => {
      const audio = context()
      if (!audio) return
      tone(audio, tier >= 2 ? 90 : 120, 0.22, {
        type: 'sine',
        gain: 0.16,
        slideTo: 45,
      })
      if (tier >= 2) {
        tone(audio, 240, 0.3, { type: 'triangle', gain: 0.05, delay: 0.03 })
      }
    },
    [context, tone]
  )

  const win = useCallback(
    (tier: number) => {
      const audio = context()
      if (!audio || tier <= 0) return
      const notes =
        tier >= 3 ? [523, 659, 784, 1046, 1318, 1568] : [523, 659, 784]
      notes.forEach((frequency, index) =>
        tone(audio, frequency, 0.55, {
          type: 'sine',
          gain: 0.07,
          delay: index * 0.085,
        })
      )
      // Sparkle above the chord for the two highest tiers.
      if (tier >= 2) {
        ;[2093, 2637, 3136].forEach((frequency, index) =>
          tone(audio, frequency, 0.25, {
            type: 'triangle',
            gain: 0.03,
            delay: 0.42 + index * 0.06,
          })
        )
      }
    },
    [context, tone]
  )

  const toggle = useCallback(() => {
    setMuted((previous) => {
      const next = !previous
      try {
        localStorage.setItem(STORAGE_KEY, next ? 'off' : 'on')
      } catch {
        // Storage can be unavailable; the toggle still works for this session.
      }
      return next
    })
  }, [])

  return { muted, toggle, tick, riser, impact, win }
}

// Haptics are best effort: desktop browsers and iOS Safari simply ignore them.
export function haptic(pattern: number | number[]) {
  const vibrate = navigator.vibrate?.bind(navigator)
  if (vibrate) vibrate(pattern)
}
