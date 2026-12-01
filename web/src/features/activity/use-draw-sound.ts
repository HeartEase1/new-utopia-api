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

// Tones are synthesized instead of shipped as audio files. The context is
// created inside the click that starts a draw, so autoplay policy is satisfied.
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
      options: { type?: OscillatorType; gain?: number; delay?: number } = {}
    ) => {
      const start = audio.currentTime + (options.delay ?? 0)
      const oscillator = audio.createOscillator()
      const envelope = audio.createGain()
      oscillator.type = options.type ?? 'triangle'
      oscillator.frequency.setValueAtTime(frequency, start)
      envelope.gain.setValueAtTime(0, start)
      envelope.gain.linearRampToValueAtTime(options.gain ?? 0.06, start + 0.01)
      envelope.gain.exponentialRampToValueAtTime(0.0001, start + duration)
      oscillator.connect(envelope).connect(audio.destination)
      oscillator.start(start)
      oscillator.stop(start + duration)
    },
    []
  )

  const tick = useCallback(
    (final: boolean) => {
      const audio = context()
      if (!audio) return
      tone(audio, final ? 1046 : 720, final ? 0.18 : 0.06, {
        gain: final ? 0.08 : 0.035,
      })
    },
    [context, tone]
  )

  const win = useCallback(
    (tier: number) => {
      const audio = context()
      if (!audio || tier <= 0) return
      const notes = tier >= 3 ? [523, 659, 784, 1046, 1318] : [523, 659, 784]
      notes.forEach((frequency, index) =>
        tone(audio, frequency, 0.5, {
          type: 'sine',
          gain: 0.07,
          delay: index * 0.09,
        })
      )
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

  return { muted, toggle, tick, win }
}
