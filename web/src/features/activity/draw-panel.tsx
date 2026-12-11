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
import { useQuery } from '@tanstack/react-query'
import { Sparkles, Ticket, Volume2, VolumeX } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Progress } from '@/components/ui/progress'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'
import { cn } from '@/lib/utils'

import { ActivityRecovery } from './activity-recovery'
import {
  activityGet,
  type ActivityStatus,
  type Draw,
  type Winners,
} from './api'
import { Celebration } from './celebration'
import { DrawResultDialog, PrizeMark, RevealRays } from './draw-result'
import { DrawRules } from './draw-rules'
import {
  bestDraw,
  celebrationTier,
  layoutPrizes,
  PRIZE_RARITY,
} from './prize-rarity'
import { PrizeWheel, type WheelPhase } from './prize-wheel'
import { ActivityRecords } from './records'
import { useActivityAction } from './use-activity-action'
import { haptic, useDrawSound } from './use-draw-sound'
import { createWheelLanding } from './wheel-motion'
import { WinnerTicker } from './winner-ticker'

// Wheel motion is driven by requestAnimationFrame rather than CSS transitions so
// the final three sectors have a deliberate, smooth slowdown. Speed is in
// degrees per second; transient angles stay outside React state.
const SPIN_SPEED = 1150

type Ease = (t: number) => number
const easeSmooth: Ease = (t) => t * t * (3 - 2 * t)
const easeIn: Ease = (t) => Math.pow(t, 1.6)

function prefersReducedMotion() {
  return (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

export function DrawPanel(props: {
  data: ActivityStatus
  onSuccess: () => Promise<unknown>
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const prizes = props.data.prizes
  const rules = props.data.rules
  const account = props.data.account
  const sound = useDrawSound()
  const winners = useQuery({
    queryKey: ['activity', 'winners'],
    queryFn: () => activityGet<Winners>('/winners'),
    staleTime: 30_000,
    refetchInterval: 60_000,
  })

  const [rotation, setRotation] = useState(0)
  const [phase, setPhase] = useState<WheelPhase>('idle')
  const [planned, setPlanned] = useState<Draw[]>([])
  const [revealed, setRevealed] = useState<Draw[]>([])
  const [resultOpen, setResultOpen] = useState(false)
  const [lastCount, setLastCount] = useState(1)
  const [impact, setImpact] = useState(0)
  const [flash, setFlash] = useState(0)
  const [celebration, setCelebration] = useState({ tier: 0, nonce: 0 })
  const [landed, setLanded] = useState<Draw | null>(null)
  const faceRef = useRef<HTMLDivElement | null>(null)
  const angleRef = useRef(0)
  const speedRef = useRef(SPIN_SPEED)
  const spinningRef = useRef(false)
  const rafRef = useRef(0)
  const lastPaint = useRef({ angle: 0, time: 0 })
  const lastTick = useRef(0)
  const timers = useRef<number[]>([])
  const mounted = useRef(true)

  const clearTimers = () => {
    timers.current.forEach((timer) => window.clearTimeout(timer))
    timers.current = []
  }
  const after = (delay: number, run: () => void) => {
    timers.current.push(
      window.setTimeout(() => {
        if (mounted.current) run()
      }, delay)
    )
  }
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      spinningRef.current = false
      window.cancelAnimationFrame(rafRef.current)
      clearTimers()
    }
  }, [])

  // Display order only: the server rolls by weight and the pointer is turned
  // onto the winning sector, so the arrangement changes no odds. Jackpots are
  // spread out with common prizes beside them, the way real wheels are drawn.
  const layout = useMemo(() => layoutPrizes(prizes), [prizes])
  const count = Math.max(1, layout.length)
  const step = 360 / count

  // Sector currently under the pointer for a given face angle. The pointer sits
  // at the top, so sector i rests under it when the face is at `360 - i * step`.
  const pointerSector = (angle: number) =>
    Math.round((((-angle % 360) + 360) % 360) / step) % count

  // Paints the face and clicks once per sector, but only while the wheel is slow
  // enough for the eye to follow it; at speed it is a blur and stays silent.
  const paint = (angle: number) => {
    angleRef.current = angle
    if (faceRef.current) {
      faceRef.current.style.transform = `rotate(${angle}deg)`
    }
    const now = performance.now()
    const elapsed = now - lastPaint.current.time
    const speed =
      elapsed > 0
        ? (Math.abs(angle - lastPaint.current.angle) * 1000) / elapsed
        : 0
    speedRef.current = speed
    const sector = pointerSector(angle)
    const previous = pointerSector(lastPaint.current.angle)
    lastPaint.current = { angle, time: now }
    if (sector === previous || speed > 700) return
    if (now - lastTick.current < 55) return
    lastTick.current = now
    const prize = layout[sector]
    sound.tick(Boolean(prize) && celebrationTier(prize.key) >= 2)
  }

  const stopFrames = () => {
    window.cancelAnimationFrame(rafRef.current)
  }

  const animateTo = (to: number, ms: number, ease: Ease, done?: () => void) => {
    stopFrames()
    const from = angleRef.current
    const distance = to - from
    const start = performance.now()
    const frame = (now: number) => {
      if (!mounted.current) return
      const t = Math.min(1, (now - start) / Math.max(1, ms))
      paint(from + distance * ease(t))
      if (t < 1) {
        rafRef.current = requestAnimationFrame(frame)
        return
      }
      done?.()
    }
    rafRef.current = requestAnimationFrame(frame)
  }

  // The wheel turns the moment the button is pressed, while the server decides,
  // so the draw never opens with a dead pause.
  const freeSpin = () => {
    stopFrames()
    spinningRef.current = true
    let last = performance.now()
    const started = last
    const frame = (now: number) => {
      if (!spinningRef.current || !mounted.current) return
      const dt = Math.min(64, now - last)
      last = now
      const ramp = Math.min(1, (now - started) / 160)
      paint(angleRef.current + (SPIN_SPEED * ramp * dt) / 1000)
      rafRef.current = requestAnimationFrame(frame)
    }
    rafRef.current = requestAnimationFrame(frame)
  }
  const stopSpin = () => {
    spinningRef.current = false
    stopFrames()
  }

  // Cruise quickly, ease into the final three sectors, then settle at the
  // awarded sector's centre. Each phase joins without stopping or jumping.
  const landTo = (
    index: number,
    speed: number,
    turns: number,
    intense: boolean,
    done?: () => void
  ) => {
    const current = angleRef.current
    const motion = createWheelLanding(current, index, count, speed, turns)
    sound.riser(motion.duration, intense)
    animateTo(
      motion.target,
      motion.duration,
      (t) =>
        (motion.angleAt(t * motion.duration) - current) /
        (motion.target - current),
      done
    )
  }

  // From a standing wheel: a short spin-up first, then the landing.
  const landFromRest = (
    index: number,
    turns: number,
    intense: boolean,
    done?: () => void
  ) => {
    animateTo(angleRef.current + 0.6 * 360, 300, easeIn, () => {
      landTo(index, 1150, turns, intense, done)
    })
  }
  const prizeIndex = (key: string) => {
    const index = layout.findIndex((prize) => prize.key === key)
    return index < 0 ? 0 : index
  }

  const impactAt = (tier: number) => {
    setImpact((previous) => previous + 1)
    setFlash((previous) => previous + 1)
    sound.impact(tier)
    haptic(tier >= 2 ? [24, 40, 26] : [18])
  }

  const finish = (draws: Draw[]) => {
    if (!mounted.current) return
    stopSpin()
    clearTimers()
    setRevealed(draws)
    setLanded(null)
    setPhase('idle')
    setResultOpen(true)
    const tier = celebrationTier(bestDraw(draws)?.prize ?? 'none')
    if (tier > 0) {
      setCelebration((previous) => ({ tier, nonce: previous.nonce + 1 }))
      sound.win(tier)
      haptic([36, 60, 36, 60, 90])
    }
  }

  const skip = () => {
    stopSpin()
    const best = bestDraw(planned)
    if (best) {
      const target = (((360 - prizeIndex(best.prize) * step) % 360) + 360) % 360
      paint(target)
      setRotation(target)
    }
    finish(planned)
  }

  // The server has already chosen the result; animate to that exact sector.
  const runSingle = (draw: Draw) => {
    stopSpin()
    clearTimers()
    const target = prizeIndex(draw.prize)
    const tier = celebrationTier(draw.prize)
    setPlanned([draw])
    setRevealed([])
    setLanded(null)
    if (prefersReducedMotion() || layout.length === 0) {
      const angle = (360 - target * step) % 360
      paint(angle)
      setRotation(angle)
      finish([draw])
      return
    }
    setPhase('landing')
    // Whole turns only: a fractional turn would rotate the face by that extra
    // fraction and stop half a wheel away from the awarded sector.
    let turns = 1
    if (tier >= 2) turns = 2
    const arrived = () => {
      setRotation(angleRef.current)
      sound.tick(true)
      impactAt(tier)
      if (tier > 0) setLanded(draw)
      after(tier > 0 ? 900 : 420, () => finish([draw]))
    }
    if (speedRef.current < 600) {
      landFromRest(target, turns, tier >= 2, arrived)
    } else {
      landTo(target, speedRef.current, turns, tier >= 2, arrived)
    }
  }

  // Ten draws are ten stops of the same wheel. Each prize is revealed exactly
  // when the pointer reaches its sector, so the strip and the wheel agree; the
  // rarest result closes the run with a spin-up and the longest crawl.
  const runTen = (draws: Draw[]) => {
    stopSpin()
    clearTimers()
    const ordered = [...draws].sort(
      (a, b) => (PRIZE_RARITY[a.prize] ?? 0) - (PRIZE_RARITY[b.prize] ?? 0)
    )
    const best = bestDraw(ordered)
    const tier = celebrationTier(best?.prize ?? 'none')
    setPlanned(ordered)
    setRevealed([])
    setLanded(null)
    if (prefersReducedMotion() || layout.length === 0) {
      const angle = (360 - prizeIndex(best?.prize ?? 'none') * step) % 360
      paint(angle)
      setRotation(angle)
      finish(ordered)
      return
    }

    const revealAt = (index: number) => {
      setRevealed(ordered.slice(0, index + 1))
      sound.tick(index === ordered.length - 1)
      haptic(index === ordered.length - 1 ? [14] : 5)
    }

    const advance = (index: number) => {
      if (!mounted.current) return
      const draw = ordered[index]
      if (!draw) return
      const target = prizeIndex(draw.prize)
      if (index < ordered.length - 1) {
        // Short hop: the wheel moves just enough to reach the next sector.
        const current = angleRef.current
        const targetAngle = (((360 - target * step) % 360) + 360) % 360
        let delta = (((targetAngle - current) % 360) + 360) % 360
        if (delta < 24) delta += 360
        animateTo(current + delta, 380, easeSmooth, () => {
          setRotation(angleRef.current)
          revealAt(index)
          after(60, () => advance(index + 1))
        })
        return
      }
      // Finale uses the same three-sector slowdown as a single draw.
      const drawTier = celebrationTier(draw.prize)
      setPhase('landing')
      const turns = 2
      animateTo(angleRef.current + 0.7 * 360, 320, easeIn, () => {
        landTo(target, 1150, turns, drawTier >= 2, () => {
          setRotation(angleRef.current)
          sound.tick(true)
          impactAt(drawTier)
          revealAt(index)
          if (drawTier > 0) setLanded(draw)
          after(drawTier > 0 ? 900 : 420, () => finish(ordered))
        })
      })
    }

    // The first prize is reached straight out of the running free spin.
    const first = prizeIndex(ordered[0].prize)
    const revealFirst = () => {
      setRotation(angleRef.current)
      revealAt(0)
      setPhase('burst')
      advance(1)
    }
    if (speedRef.current < 600) {
      landFromRest(first, 2, tier >= 2, revealFirst)
    } else {
      landTo(first, speedRef.current, 2, tier >= 2, revealFirst)
    }
  }

  const action = useActivityAction<{ count: number }, Draw[]>({
    userId: account.user_id,
    operation: 'draw',
    path: '/draw',
    onSuccess: async (draws) => {
      if (!mounted.current) return
      if (draws.length === 1) runSingle(draws[0])
      else runTen(draws)
      void winners.refetch()
      await props.onSuccess()
    },
    onError: () => {
      void props.onSuccess()
      if (!mounted.current) return
      stopSpin()
      clearTimers()
      if (prefersReducedMotion()) {
        if (mounted.current) setPhase('idle')
      } else {
        // Bring the running wheel to rest on the nearest sector.
        const rest = Math.round(angleRef.current / step) * step
        animateTo(rest, 380, easeSmooth, () => {
          setRotation(angleRef.current)
          if (mounted.current) setPhase('idle')
        })
      }
    },
  })

  const start = (count: number) => {
    if (phase !== 'idle' || !action.run({ count })) return
    setResultOpen(false)
    setLastCount(count)
    setPlanned([])
    setRevealed([])
    setLanded(null)
    clearTimers()
    setPhase('spinning')
    // Sound must be unlocked by this click; the wheel starts turning now, not
    // when the server answers.
    sound.tick()
    if (!prefersReducedMotion()) freeSpin()
  }

  const drawsLeft = Math.max(0, rules.draw_limit - account.draw_count)
  const eligibilityCheckedToday = account.eligibility_date === props.data.date
  const drawPaused =
    !props.data.config.enabled || !props.data.config.draw_enabled
  let blocked = ''
  if (action.pending || action.cooldown > 0) {
    blocked = t('Resolve the previous operation before starting another.')
  } else if (!props.data.group_allowed) {
    blocked = t(
      'Only users in the default account group can participate in activities'
    )
  } else if (drawPaused) {
    blocked = t('Drawing is paused')
  } else if (eligibilityCheckedToday && !account.eligible) {
    blocked = t(
      'Add CNY {{amount}} in eligible wallet funding in the last 7 days to unlock draws and redemptions',
      { amount: formatNumber(rules.eligibility_cents / 100, locale) }
    )
  } else if (account.points < rules.draw_cost) {
    blocked = t('You need {{count}} points to draw', {
      count: rules.draw_cost,
    })
  } else if (drawsLeft === 0) {
    blocked = t('Daily draw limit reached')
  }
  const batchCost = rules.draw_cost * rules.batch_size
  let tenBlocked = blocked
  if (!tenBlocked && drawsLeft < rules.batch_size) {
    tenBlocked = t('A ten-draw needs {{count}} draws left today', {
      count: rules.batch_size,
    })
  }
  if (!tenBlocked && account.points < batchCost) {
    tenBlocked = t('A ten-draw needs {{count}} points', {
      count: formatNumber(batchCost, locale),
    })
  }
  const busy = phase !== 'idle'
  const pityLeft = Math.max(0, rules.pity_after - account.pity)
  const pityNear = pityLeft <= 5

  let phaseLabel = ''
  if (landed) {
    phaseLabel =
      celebrationTier(landed.prize) >= 2 ? t('Big win!') : t('You won')
  } else if (phase === 'spinning') phaseLabel = t('Spinning…')
  else if (phase === 'landing') phaseLabel = t('Almost there…')
  else if (phase === 'burst') {
    phaseLabel = t('Revealing {{current}} / {{total}}', {
      current: revealed.length,
      total: planned.length,
    })
  }

  let hubLabel = t('Spin')
  let hubDetail = t('{{count}} points', { count: rules.draw_cost })
  if (phase === 'burst') {
    hubLabel = `${revealed.length}/${planned.length}`
    hubDetail = t('Drawing…')
  } else if (busy) {
    hubLabel = '…'
    hubDetail = t('Drawing…')
  }
  const againCount = lastCount > 1 ? rules.batch_size : 1
  const againDisabled = busy || !!(againCount > 1 ? tenBlocked : blocked)

  return (
    <div className='space-y-5'>
      <Celebration tier={celebration.tier} nonce={celebration.nonce} />

      {/* Focus the eye on the wheel while it moves. */}
      <div
        aria-hidden
        className={cn(
          'pointer-events-none fixed inset-0 z-30 bg-[radial-gradient(circle_at_50%_42%,transparent_16%,rgba(2,6,23,0.55)_78%)] transition-opacity duration-500',
          busy ? 'opacity-100' : 'opacity-0'
        )}
      />
      {flash > 0 && (
        <div
          key={`flash-${flash}`}
          aria-hidden
          className='activity-flash pointer-events-none fixed inset-0 z-50 bg-gradient-to-b from-amber-100/80 via-amber-200/40 to-transparent'
        />
      )}
      {landed && (
        <div
          aria-hidden
          className='pointer-events-none fixed inset-0 z-[45] flex items-center justify-center'
        >
          <div className='relative flex items-center justify-center'>
            <RevealRays className='size-[min(90vw,32rem)]' />
            <div className='activity-reveal relative w-44 sm:w-52'>
              <PrizeMark draw={landed} size='lg' />
            </div>
          </div>
        </div>
      )}

      <Card
        className={cn(
          'relative z-40 overflow-hidden transition-shadow',
          phase === 'landing' && 'shadow-[0_0_60px_-10px_rgba(245,158,11,0.55)]'
        )}
      >
        <CardHeader>
          <div className='flex flex-wrap items-center justify-between gap-2'>
            <CardTitle className='flex items-center gap-2'>
              <Ticket className='size-5' aria-hidden />
              {t('Lucky draw')}
            </CardTitle>
            <div className='flex items-center gap-1'>
              <DrawRules data={props.data} />
              <Button
                size='icon'
                variant='ghost'
                aria-label={sound.muted ? t('Unmute sound') : t('Mute sound')}
                aria-pressed={!sound.muted}
                onClick={sound.toggle}
              >
                {sound.muted ? (
                  <VolumeX className='size-4' aria-hidden />
                ) : (
                  <Volume2 className='size-4' aria-hidden />
                )}
              </Button>
            </div>
          </div>
        </CardHeader>
        <CardContent className='space-y-3 sm:space-y-5'>
          <ActivityRecovery
            pending={!!action.pending && !busy}
            cooldown={action.cooldown}
            busy={busy}
            onRetry={() => start(action.pending?.count ?? 1)}
          />
          <div className='[@media(max-height:720px)]:hidden'>
            <WinnerTicker data={winners.data} />
          </div>

          <div
            key={`impact-${impact}`}
            className={cn(
              'grid gap-4 sm:gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)] lg:items-center',
              impact > 0 && phase === 'idle' && 'activity-impact'
            )}
          >
            <div className='space-y-2 lg:row-span-2 lg:self-center'>
              <PrizeWheel
                prizes={layout}
                quotaPerBalance={props.data.config.quota_per_balance}
                rotation={rotation}
                faceRef={faceRef}
                phase={phase}
                hubLabel={hubLabel}
                hubDetail={hubDetail}
                hubDisabled={busy || !!blocked}
                onHubClick={() => start(1)}
              />
              <p
                className={cn(
                  'h-5 text-center text-sm font-semibold transition-colors',
                  phase === 'landing'
                    ? 'text-amber-600 dark:text-amber-400'
                    : 'text-muted-foreground'
                )}
                aria-live='polite'
              >
                {phaseLabel}
              </p>
            </div>

            {planned.length > 1 && (busy || revealed.length > 0) && (
              <div className='lg:col-start-2 lg:row-start-1'>
                <div aria-live='polite' className='grid grid-cols-5 gap-1.5'>
                  {Array.from({ length: planned.length }, (_, index) => {
                    const draw = revealed[index]
                    return draw ? (
                      <div key={draw.id} className='activity-card-pop'>
                        <PrizeMark draw={draw} size='sm' />
                      </div>
                    ) : (
                      <div
                        key={`slot-${index}`}
                        aria-hidden
                        className='bg-muted/30 flex min-h-12 items-center justify-center rounded-xl border border-dashed'
                      >
                        <span className='text-muted-foreground/40 text-xs'>
                          ?
                        </span>
                      </div>
                    )
                  })}
                </div>
              </div>
            )}
            <div className='space-y-4 lg:col-start-2 lg:row-start-2'>
              <div className='grid grid-cols-2 gap-2'>
                <Button
                  size='lg'
                  variant='outline'
                  className='h-auto flex-col gap-0 py-3'
                  disabled={busy || !!blocked}
                  onClick={() => start(1)}
                >
                  <span className='font-semibold'>{t('Single draw')}</span>
                  <span className='text-muted-foreground text-xs'>
                    {t('{{count}} points', { count: rules.draw_cost })}
                  </span>
                </Button>
                <Button
                  size='lg'
                  className='h-auto flex-col gap-0 bg-gradient-to-br from-amber-400 to-orange-600 py-3 text-white shadow-lg shadow-orange-500/25 hover:from-amber-400 hover:to-orange-500'
                  disabled={busy || !!tenBlocked}
                  onClick={() => start(rules.batch_size)}
                >
                  <span className='flex items-center gap-1 font-semibold'>
                    <Sparkles className='size-4' aria-hidden />
                    {t('Ten-draw')}
                  </span>
                  <span className='text-xs text-white/85'>
                    {t('{{count}} points', {
                      count: formatNumber(batchCost, locale),
                    })}
                  </span>
                </Button>
              </div>

              {busy && planned.length > 0 && (
                <Button variant='ghost' className='w-full' onClick={skip}>
                  {t('Skip animation')}
                </Button>
              )}
              {!busy && (blocked || tenBlocked) && (
                <p
                  role='note'
                  className='rounded-lg bg-amber-500/10 px-3 py-2 text-sm text-amber-800 dark:text-amber-200'
                >
                  {blocked || tenBlocked}
                </p>
              )}

              <dl className='grid grid-cols-2 gap-2 text-sm'>
                <div className='bg-muted/40 rounded-lg px-3 py-2'>
                  <dt className='text-muted-foreground text-xs'>
                    {t('Points')}
                  </dt>
                  <dd className='text-lg font-semibold tabular-nums'>
                    {formatNumber(account.points, locale)}
                  </dd>
                </div>
                <div className='bg-muted/40 rounded-lg px-3 py-2'>
                  <dt className='text-muted-foreground text-xs'>
                    {t('Draws left today')}
                  </dt>
                  <dd className='text-lg font-semibold tabular-nums'>
                    {drawsLeft} / {rules.draw_limit}
                  </dd>
                </div>
              </dl>

              <div className='space-y-1.5'>
                <p className='text-muted-foreground text-xs'>
                  {t(
                    'Daily attempts reset at Beijing midnight. Guarantee progress carries over; winning 1 or 10 balance resets it.'
                  )}
                </p>
                <div className='flex items-center justify-between gap-2 text-sm'>
                  <span className='text-muted-foreground'>
                    {t('Guarantee progress')}
                  </span>
                  <span
                    className={cn(
                      'text-right font-medium',
                      pityNear && 'text-amber-600 dark:text-amber-400',
                      pityNear && 'motion-safe:animate-pulse'
                    )}
                  >
                    {pityLeft <= 1
                      ? t('Your next balance reward is guaranteed')
                      : t('Guaranteed balance reward within {{count}} draws', {
                          count: pityLeft,
                        })}
                  </span>
                </div>
                <Progress
                  value={Math.min(100, (account.pity / rules.pity_after) * 100)}
                  aria-label={t('Guarantee progress')}
                />
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      <DrawResultDialog
        draws={revealed}
        open={resultOpen && !busy && revealed.length > 0}
        onOpenChange={setResultOpen}
        againLabel={againCount > 1 ? t('Another ten-draw') : t('Draw again')}
        againDisabled={againDisabled}
        onAgain={() => start(againCount)}
      />
      <ActivityRecords kind='draws' compact />
    </div>
  )
}
