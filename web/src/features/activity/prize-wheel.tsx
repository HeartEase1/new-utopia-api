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
import { Coins, Sparkles, Wallet } from 'lucide-react'
import { useEffect, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'

import { formatQuotaWithCurrency } from '@/lib/currency'
import { cn } from '@/lib/utils'

import type { Prize } from './api'
import { prizeLabels } from './labels'
import { JACKPOTS } from './prize-rarity'

const SIZE = 400
const CENTER = SIZE / 2
const RADIUS = 192
const BULBS = 16
// Vertical middle of a label drawn above the center, before rotation.
const LABEL_MIDDLE = 73

function point(angleDegrees: number, radius: number) {
  const radians = (angleDegrees * Math.PI) / 180
  return {
    x: CENTER + radius * Math.sin(radians),
    y: CENTER - radius * Math.cos(radians),
  }
}

function sectorPath(from: number, to: number) {
  const start = point(from, RADIUS)
  const end = point(to, RADIUS)
  const largeArc = to - from > 180 ? 1 : 0
  return `M${CENTER} ${CENTER}L${start.x} ${start.y}A${RADIUS} ${RADIUS} 0 ${largeArc} 1 ${end.x} ${end.y}Z`
}

// Labels in the lower half are turned upright once the wheel rests, so nothing
// has to be read upside down. The flip follows the target rotation, so it
// happens during the spin while the face is moving anyway.
function upsideDown(angle: number, rotation: number) {
  const screen = (((angle + rotation) % 360) + 360) % 360
  return screen > 100 && screen < 260
}

function sectorText(
  prize: Prize,
  quotaPerBalance: number,
  t: (key: string) => string
) {
  if (prize.key === 'none') return { value: t('Thanks'), unit: '' }
  if (prize.asset === 'coins') {
    return { value: `${prize.min}-${prize.max}`, unit: t('Coins') }
  }
  if (prize.asset === 'balance') {
    // Show exactly what is credited, in the site's own display currency.
    const value =
      quotaPerBalance > 0
        ? formatQuotaWithCurrency((quotaPerBalance * prize.min) / 10)
        : String(prize.min / 10)
    return { value, unit: t('Balance') }
  }
  return { value: String(prize.min), unit: t('Points') }
}

function SectorIcon(props: {
  asset: string
  color: string
  x: number
  y: number
}) {
  let Icon = Sparkles
  if (props.asset === 'coins') Icon = Coins
  if (props.asset === 'balance') Icon = Wallet
  return (
    <Icon
      x={props.x}
      y={props.y}
      size={20}
      color={props.color}
      strokeWidth={2}
      opacity={0.7}
      aria-hidden
    />
  )
}

// The pointer sits at the top; the server-selected sector is rotated under it.
// The hub is the draw button itself, so the main action sits where the eye is.
export type WheelPhase = 'idle' | 'spinning' | 'landing' | 'burst'

export function PrizeWheel(props: {
  prizes: Prize[]
  quotaPerBalance: number
  rotation: number
  faceRef: RefObject<HTMLDivElement | null>
  phase: WheelPhase
  hubLabel: string
  hubDetail: string
  hubDisabled: boolean
  onHubClick: () => void
}) {
  const { t } = useTranslation()
  const count = Math.max(1, props.prizes.length)
  const step = 360 / count
  const moving = props.phase !== 'idle'
  const tense = props.phase === 'landing'
  let halo = 'bg-amber-200/30'
  if (moving) halo = 'bg-amber-300/50 opacity-100'
  if (tense) halo = 'bg-amber-400/70 opacity-100'

  // The parent animates the face imperatively (one continuous rAF landing); this
  // effect only puts the face back on the settled angle after a re-render, such
  // as the impact remount.
  useEffect(() => {
    const node = props.faceRef.current
    if (node) node.style.transform = `rotate(${props.rotation}deg)`
  }, [props.faceRef, props.rotation])

  return (
    <div
      data-phase={props.phase}
      className={cn(
        'relative mx-auto aspect-square w-full max-w-[270px] sm:max-w-[350px] lg:max-w-[400px]',
        '[@media(max-height:720px)]:max-w-[200px]',
        tense && 'activity-tense'
      )}
    >
      {/* Soft halo. */}
      <div
        aria-hidden
        className={cn(
          'absolute -inset-2 rounded-full blur-xl transition-opacity duration-500',
          halo
        )}
      />
      {/* Thin ring with marquee dots. */}
      <div
        aria-hidden
        className='absolute inset-0 rounded-full bg-gradient-to-b from-amber-200 to-amber-400 p-[2.5%] shadow-lg shadow-amber-900/10 dark:from-amber-500/60 dark:to-amber-700/60'
      >
        <div className='relative h-full w-full rounded-full bg-white dark:bg-zinc-900'>
          {Array.from({ length: BULBS }, (_, index) => {
            const angle = (index * 360) / BULBS
            const lit = moving ? index % 2 === 0 : true
            return (
              <span
                key={index}
                className={cn(
                  'absolute size-[1.6%] -translate-x-1/2 -translate-y-1/2 rounded-full transition-colors',
                  lit ? 'bg-amber-400' : 'bg-amber-200',
                  moving && 'motion-safe:animate-pulse'
                )}
                style={{
                  left: `${50 + 48.4 * Math.sin((angle * Math.PI) / 180)}%`,
                  top: `${50 - 48.4 * Math.cos((angle * Math.PI) / 180)}%`,
                  animationDelay: moving ? `${(index % 2) * 300}ms` : undefined,
                }}
              />
            )
          })}
        </div>
      </div>

      {/* Rotating face. Its transform is driven frame by frame by the parent. */}
      <div
        ref={props.faceRef}
        className='absolute inset-[7%] rounded-full will-change-transform'
      >
        <svg
          viewBox={`0 0 ${SIZE} ${SIZE}`}
          role='img'
          aria-label={t('Prize pool')}
          className='h-full w-full drop-shadow-sm'
        >
          <defs>
            <linearGradient id='wheel-gold' x1='0' y1='0' x2='0' y2='1'>
              <stop offset='0%' stopColor='#fbbf24' />
              <stop offset='100%' stopColor='#f59e0b' />
            </linearGradient>
            <radialGradient id='wheel-inner' cx='50%' cy='45%' r='60%'>
              <stop offset='60%' stopColor='#ffffff' stopOpacity='0' />
              <stop offset='100%' stopColor='#000000' stopOpacity='0.05' />
            </radialGradient>
          </defs>
          {props.prizes.map((prize, index) => {
            const angle = index * step
            const jackpot = JACKPOTS.has(prize.key)
            const empty = prize.key === 'none'
            let fill = index % 2 === 0 ? '#ffffff' : '#fff7ed'
            if (jackpot) fill = 'url(#wheel-gold)'
            if (empty) fill = '#f8fafc'
            let ink = '#92400e'
            if (jackpot) ink = '#431407'
            if (empty) ink = '#94a3b8'
            const text = sectorText(prize, props.quotaPerBalance, t)
            return (
              <g key={prize.key}>
                <title>{t(prizeLabels[prize.key] ?? prize.key)}</title>
                {count === 1 ? (
                  <circle cx={CENTER} cy={CENTER} r={RADIUS} fill={fill} />
                ) : (
                  <path
                    d={sectorPath(angle - step / 2, angle + step / 2)}
                    fill={fill}
                    stroke='#fde68a'
                    strokeWidth='1'
                  />
                )}
                <g
                  transform={`rotate(${angle} ${CENTER} ${CENTER})`}
                  textAnchor='middle'
                  fill={ink}
                >
                  <g
                    transform={
                      upsideDown(angle, props.rotation)
                        ? `rotate(180 ${CENTER} ${LABEL_MIDDLE})`
                        : undefined
                    }
                  >
                    {empty ? (
                      <text
                        x={CENTER}
                        y={LABEL_MIDDLE + 5}
                        fontSize='17'
                        fontWeight='600'
                      >
                        {text.value}
                      </text>
                    ) : (
                      <>
                        <text
                          x={CENTER}
                          y={52}
                          fontSize={text.value.length > 4 ? 18 : 22}
                          fontWeight='700'
                        >
                          {text.value}
                        </text>
                        <text
                          x={CENTER}
                          y={69}
                          fontSize='11'
                          fontWeight='500'
                          opacity='0.7'
                        >
                          {text.unit}
                        </text>
                        <SectorIcon
                          asset={prize.asset}
                          color={ink}
                          x={CENTER - 10}
                          y={79}
                        />
                      </>
                    )}
                  </g>
                </g>
              </g>
            )
          })}
          <circle
            cx={CENTER}
            cy={CENTER}
            r={RADIUS}
            fill='url(#wheel-inner)'
            pointerEvents='none'
          />
          <circle
            cx={CENTER}
            cy={CENTER}
            r={RADIUS - 0.5}
            fill='none'
            stroke='#fbbf24'
            strokeOpacity='0.35'
            strokeWidth='1'
          />
        </svg>
      </div>

      {/* Golden ring that flares while the wheel is about to stop. */}
      <div
        aria-hidden
        className={cn(
          'pointer-events-none absolute inset-[2%] rounded-full ring-2 ring-amber-400/0 transition-shadow duration-300',
          tense && 'ring-amber-400/70 shadow-[0_0_40px_rgba(251,191,36,0.55)]'
        )}
      />

      {/* Pointer. */}
      <svg
        aria-hidden
        viewBox='0 0 32 40'
        className='absolute top-[1%] left-1/2 z-10 w-[9%] -translate-x-1/2 drop-shadow-md'
      >
        <path
          d='M16 38L3 8a13 13 0 1 1 26 0Z'
          fill='#f59e0b'
          stroke='#ffffff'
          strokeWidth='2.5'
          strokeLinejoin='round'
        />
        <circle cx='16' cy='11' r='4' fill='#ffffff' />
      </svg>

      {/* Hub button. */}
      <div className='absolute inset-0 flex items-center justify-center'>
        <button
          type='button'
          disabled={props.hubDisabled}
          onClick={props.onHubClick}
          className={cn(
            'relative flex size-[29%] flex-col items-center justify-center rounded-full border-2 border-white bg-gradient-to-b from-amber-400 to-amber-500 text-amber-950 shadow-[0_6px_18px_rgba(120,53,15,0.25),inset_0_1px_0_rgba(255,255,255,0.7)] outline-none transition-transform focus-visible:ring-4 focus-visible:ring-amber-300 dark:text-amber-50',
            !props.hubDisabled &&
              'cursor-pointer hover:scale-105 active:scale-95',
            props.hubDisabled && !moving && 'opacity-60 grayscale-[0.4]'
          )}
        >
          <span className='text-base leading-tight font-bold sm:text-lg'>
            {props.hubLabel}
          </span>
          <span className='text-[10px] font-medium tabular-nums opacity-75'>
            {props.hubDetail}
          </span>
        </button>
      </div>
    </div>
  )
}
