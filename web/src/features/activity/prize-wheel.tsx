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
import { Gift } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { cn } from '@/lib/utils'

import type { Prize } from './api'
import { prizeLabels } from './labels'

const SIZE = 400
const CENTER = SIZE / 2
const HUB = 66
const BULBS = 24

// Two shades per asset keep neighbouring sectors distinguishable even when two
// prizes of the same kind sit next to each other.
const FILLS: Record<string, [string, string]> = {
  points: ['#fef3c7', '#fde68a'],
  coins: ['#ffedd5', '#fed7aa'],
  balance: ['#d1fae5', '#a7f3d0'],
  none: ['#f1f5f9', '#e2e8f0'],
}
const INKS: Record<string, string> = {
  points: '#92400e',
  coins: '#9a3412',
  balance: '#065f46',
  none: '#475569',
}

function point(angleDegrees: number, radius: number) {
  const radians = (angleDegrees * Math.PI) / 180
  return {
    x: CENTER + radius * Math.sin(radians),
    y: CENTER - radius * Math.cos(radians),
  }
}

function sectorPath(from: number, to: number, radius: number) {
  const start = point(from, radius)
  const end = point(to, radius)
  const largeArc = to - from > 180 ? 1 : 0
  return `M${CENTER} ${CENTER}L${start.x} ${start.y}A${radius} ${radius} 0 ${largeArc} 1 ${end.x} ${end.y}Z`
}

// The pointer sits at the top, so the server-selected sector is rotated into
// that position while the wheel keeps spinning forward.
export function PrizeWheel(props: {
  prizes: Prize[]
  rotation: number
  duration: number
  easing: string
  spinning: boolean
  remaining: number
}) {
  const { t } = useTranslation()
  const count = Math.max(1, props.prizes.length)
  const step = 360 / count
  const landedIndex =
    count > 0
      ? ((Math.round(-props.rotation / step) % count) + count) % count
      : 0
  const landedKey = props.spinning ? null : props.prizes[landedIndex]?.key

  return (
    <div className='relative mx-auto w-full max-w-[360px] py-4'>
      <div
        aria-hidden
        className={cn(
          'absolute inset-0 rounded-full blur-2xl transition-opacity duration-500',
          props.spinning ? 'bg-amber-400/30 opacity-100' : 'bg-amber-500/10'
        )}
      />
      <div className='relative aspect-square'>
        <svg
          viewBox={`0 0 ${SIZE} ${SIZE}`}
          className='absolute inset-0 h-full w-full drop-shadow-2xl'
          aria-hidden
        >
          <defs>
            <linearGradient id='activity-rim' x1='0' y1='0' x2='0' y2='1'>
              <stop offset='0%' stopColor='#fbbf24' />
              <stop offset='45%' stopColor='#b45309' />
              <stop offset='100%' stopColor='#7c2d12' />
            </linearGradient>
          </defs>
          <circle cx={CENTER} cy={CENTER} r={196} fill='url(#activity-rim)' />
          <circle
            cx={CENTER}
            cy={CENTER}
            r={188}
            fill='none'
            stroke='#7c2d12'
            strokeOpacity='0.45'
            strokeWidth='2'
          />
          {Array.from({ length: BULBS }, (_, index) => {
            const bulb = point((index * 360) / BULBS, 195)
            const on = props.spinning ? index % 2 === 0 : index % 3 === 0
            return (
              <circle
                key={index}
                cx={bulb.x}
                cy={bulb.y}
                r={4.2}
                fill={on ? '#fffbeb' : '#fcd34d'}
                className={cn(props.spinning && 'motion-safe:animate-pulse')}
                style={
                  props.spinning
                    ? { animationDelay: `${(index % 4) * 120}ms` }
                    : undefined
                }
              />
            )
          })}
        </svg>

        <div
          className='absolute inset-[6.5%] overflow-hidden rounded-full shadow-[inset_0_2px_18px_rgba(120,53,15,0.45)] will-change-transform'
          style={{
            transform: `rotate(${props.rotation}deg)`,
            transitionDuration: `${props.duration}ms`,
            transitionTimingFunction: props.easing,
            transitionProperty: 'transform',
          }}
        >
          <svg
            viewBox={`0 0 ${SIZE} ${SIZE}`}
            role='img'
            aria-label={t('Prize pool')}
            className='h-full w-full'
          >
            {props.prizes.map((prize, index) => {
              const angle = index * step
              const from = angle - step / 2
              const to = angle + step / 2
              const fills = FILLS[prize.asset] ?? FILLS.none
              const ink = INKS[prize.asset] ?? INKS.none
              const fill = fills[index % 2]
              const label = t(prizeLabels[prize.key] ?? prize.key)
              const dot = point(angle, 168)
              let value = String(prize.min)
              let unit = t('Points')
              if (prize.key === 'none') {
                value = '✦'
                unit = t('Better luck next time')
              } else if (prize.asset === 'coins') {
                value = `${prize.min}–${prize.max}`
                unit = t('Shop coins')
              } else if (prize.asset === 'balance') {
                value = String(prize.min / 10)
                unit = t('Balance')
              }
              const highlighted = landedKey === prize.key
              return (
                <g key={prize.key}>
                  <title>{label}</title>
                  <path
                    d={
                      count === 1
                        ? `M${CENTER} ${CENTER - 196}a196 196 0 1 1 0 392a196 196 0 1 1 0 -392Z`
                        : sectorPath(from, to, 200)
                    }
                    fill={fill}
                    stroke='#fffbeb'
                    strokeWidth='1.5'
                  />
                  <path
                    d={sectorPath(from + step * 0.06, to - step * 0.06, 198)}
                    fill='#ffffff'
                    fillOpacity={highlighted ? 0.5 : 0.22}
                  />
                  <circle
                    cx={dot.x}
                    cy={dot.y}
                    r={highlighted ? 11 : 8}
                    fill={ink}
                    fillOpacity={highlighted ? 0.95 : 0.55}
                  />
                  <g
                    transform={`rotate(${angle} ${CENTER} ${CENTER})`}
                    fill={ink}
                    textAnchor='middle'
                  >
                    <text x={CENTER} y={96} fontSize='25' fontWeight='800'>
                      {value}
                    </text>
                    <text
                      x={CENTER}
                      y={113}
                      fontSize='10'
                      fontWeight='600'
                      opacity='0.85'
                      textLength={unit.length > 8 ? 56 : undefined}
                      lengthAdjust='spacingAndGlyphs'
                    >
                      {unit}
                    </text>
                  </g>
                </g>
              )
            })}
            <circle
              cx={CENTER}
              cy={CENTER}
              r={HUB + 6}
              fill='#fffbeb'
              fillOpacity='0.55'
            />
          </svg>
        </div>

        <div
          aria-hidden
          className='pointer-events-none absolute inset-[6.5%] rounded-full bg-[radial-gradient(circle_at_50%_22%,rgba(255,255,255,0.38),transparent_58%)]'
        />
        <div
          aria-hidden
          className={cn(
            'pointer-events-none absolute inset-0 rounded-full ring-4 ring-amber-300/50 transition-opacity duration-300',
            props.spinning
              ? 'opacity-100 motion-safe:animate-pulse'
              : 'opacity-0'
          )}
        />

        <div className='pointer-events-none absolute inset-0 flex items-center justify-center'>
          <div className='relative flex size-[27%] flex-col items-center justify-center rounded-full shadow-[0_6px_18px_rgba(120,53,15,0.45),inset_0_-3px_10px_rgba(120,53,15,0.35)]'>
            <div className='absolute inset-0 rounded-full bg-gradient-to-br from-amber-200 via-amber-500 to-amber-800' />
            <div className='absolute inset-[7%] rounded-full border border-amber-100/70' />
            <Gift
              className={cn(
                'relative size-7 text-amber-50 drop-shadow',
                props.spinning && 'motion-safe:animate-bounce'
              )}
              aria-hidden
            />
            <span className='relative text-[10px] font-semibold text-amber-50/90 tabular-nums'>
              {t('{{count}} left', { count: props.remaining })}
            </span>
          </div>
        </div>

        <svg
          className='pointer-events-none absolute -top-3 left-1/2 w-10 -translate-x-1/2 drop-shadow-lg'
          viewBox='0 0 40 52'
          aria-hidden
        >
          <path
            d='M4 3H36L20 48Z'
            fill='#7f1d1d'
            stroke='#fef3c7'
            strokeWidth='3'
            strokeLinejoin='round'
          />
          <circle cx='20' cy='14' r='4' fill='#fef3c7' />
        </svg>
      </div>
    </div>
  )
}
