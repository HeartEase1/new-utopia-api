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
import { motion, useReducedMotion } from 'motion/react'
import { useEffect, useRef } from 'react'

type Particle = {
  x: number
  y: number
  vx: number
  vy: number
  size: number
  rotation: number
  spin: number
  color: string
  shape: 'rect' | 'circle'
  life: number
}

const PALETTES: Record<number, string[]> = {
  1: ['#fbbf24', '#fde68a', '#f97316'],
  2: ['#fbbf24', '#f97316', '#34d399', '#fef3c7'],
  3: ['#fbbf24', '#f97316', '#34d399', '#60a5fa', '#f472b6', '#fef3c7'],
}

// A dependent canvas burst. Every celebration change replays it, and reduced
// motion skips the canvas entirely rather than animating invisibly.
export function Celebration(props: { tier: number; nonce: number }) {
  const reduced = useReducedMotion()
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const frameRef = useRef<number | null>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || reduced || props.tier <= 0 || props.nonce === 0) return
    const context = canvas.getContext('2d')
    if (!context) return
    const ratio = window.devicePixelRatio || 1
    const width = window.innerWidth
    const height = window.innerHeight
    canvas.width = width * ratio
    canvas.height = height * ratio
    canvas.style.width = `${width}px`
    canvas.style.height = `${height}px`
    context.setTransform(ratio, 0, 0, ratio, 0, 0)

    const palette = PALETTES[Math.min(3, props.tier)] ?? PALETTES[1]
    let count = 55
    if (props.tier >= 3) count = 180
    else if (props.tier === 2) count = 110
    const origins =
      props.tier >= 2
        ? [
            { x: width * 0.5, y: height * 0.34 },
            { x: width * 0.12, y: height * 0.78 },
            { x: width * 0.88, y: height * 0.78 },
          ]
        : [{ x: width * 0.5, y: height * 0.34 }]

    const particles: Particle[] = Array.from({ length: count }, () => {
      const origin = origins[Math.floor(Math.random() * origins.length)]
      const angle = Math.random() * Math.PI * 2
      const speed = 3 + Math.random() * (props.tier >= 2 ? 9 : 6)
      return {
        x: origin.x,
        y: origin.y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 4,
        size: 4 + Math.random() * 6,
        rotation: Math.random() * Math.PI,
        spin: (Math.random() - 0.5) * 0.3,
        color: palette[Math.floor(Math.random() * palette.length)],
        shape: Math.random() > 0.35 ? 'rect' : 'circle',
        life: 1,
      }
    })

    let elapsed = 0
    const tick = () => {
      elapsed += 16
      context.clearRect(0, 0, width, height)
      let alive = false
      for (const particle of particles) {
        if (particle.life <= 0) continue
        alive = true
        particle.vy += 0.18
        particle.vx *= 0.995
        particle.x += particle.vx
        particle.y += particle.vy
        particle.rotation += particle.spin
        // Fade out over the last 35% of the run.
        particle.life -= 0.011
        context.save()
        context.globalAlpha = Math.max(0, particle.life)
        context.translate(particle.x, particle.y)
        context.rotate(particle.rotation)
        context.fillStyle = particle.color
        if (particle.shape === 'circle') {
          context.beginPath()
          context.arc(0, 0, particle.size / 2, 0, Math.PI * 2)
          context.fill()
        } else {
          context.fillRect(
            -particle.size / 2,
            -particle.size / 4,
            particle.size,
            particle.size / 2
          )
        }
        context.restore()
      }
      if (alive && elapsed < 4200) {
        frameRef.current = window.requestAnimationFrame(tick)
      } else {
        context.clearRect(0, 0, width, height)
      }
    }
    frameRef.current = window.requestAnimationFrame(tick)
    return () => {
      if (frameRef.current !== null) {
        window.cancelAnimationFrame(frameRef.current)
      }
      context.clearRect(0, 0, width, height)
    }
  }, [props.tier, props.nonce, reduced])

  if (reduced || props.tier <= 0) return null
  return (
    <motion.canvas
      ref={canvasRef}
      aria-hidden
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className='pointer-events-none fixed inset-0 z-[60]'
    />
  )
}
