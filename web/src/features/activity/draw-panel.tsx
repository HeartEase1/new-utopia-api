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
import { useMutation, useQuery } from '@tanstack/react-query'
import { Sparkles, Ticket, Volume2, VolumeX } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Progress } from '@/components/ui/progress'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'
import { handleServerError } from '@/lib/handle-server-error'
import { cn } from '@/lib/utils'

import {
  activityGet,
  activityPost,
  activityRequestKey,
  type ActivityStatus,
  type Draw,
  type Winners,
} from './api'
import { Celebration } from './celebration'
import { DrawResultDialog, PrizeMark } from './draw-result'
import { DrawRules } from './draw-rules'
import { bestDraw, celebrationTier, PRIZE_RARITY } from './prize-rarity'
import { PrizeWheel } from './prize-wheel'
import { ActivityRecords } from './records'
import { useDrawSound } from './use-draw-sound'
import { WinnerTicker } from './winner-ticker'

const SPIN_EASING = 'cubic-bezier(0.15, 0.85, 0.12, 1)'
const LAND_EASING = 'cubic-bezier(0.22, 1.35, 0.36, 1)'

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
  const [duration, setDuration] = useState(3200)
  const [easing, setEasing] = useState(SPIN_EASING)
  const [spinning, setSpinning] = useState(false)
  const [planned, setPlanned] = useState<Draw[]>([])
  const [revealed, setRevealed] = useState<Draw[]>([])
  const [resultOpen, setResultOpen] = useState(false)
  const [lastCount, setLastCount] = useState(1)
  const [celebration, setCelebration] = useState({ tier: 0, nonce: 0 })
  const rotationRef = useRef(0)
  const timers = useRef<number[]>([])
  const mounted = useRef(true)

  const clearTimers = () => {
    timers.current.forEach((timer) => window.clearTimeout(timer))
    timers.current = []
  }
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      clearTimers()
    }
  }, [])

  const step = 360 / Math.max(1, prizes.length)
  // Always spin forward, and stop with the chosen sector under the pointer.
  const spinTo = (index: number, milliseconds: number, curve: string) => {
    const target = (360 - index * step) % 360
    const current = rotationRef.current
    const delta = (((target - current) % 360) + 360) % 360
    const turns = milliseconds > 2000 ? 6 * 360 : 360
    rotationRef.current = current + turns + delta
    setDuration(milliseconds)
    setEasing(curve)
    setRotation(rotationRef.current)
  }

  const finish = (draws: Draw[]) => {
    if (!mounted.current) return
    clearTimers()
    setRevealed(draws)
    setSpinning(false)
    setResultOpen(true)
    const tier = celebrationTier(bestDraw(draws)?.prize ?? 'none')
    if (tier > 0) {
      setCelebration((previous) => ({ tier, nonce: previous.nonce + 1 }))
      sound.win(tier)
    }
  }

  const skip = () => {
    const best = bestDraw(planned)
    const target = prizes.findIndex((prize) => prize.key === best?.prize)
    if (target >= 0) {
      rotationRef.current = (360 - target * step) % 360
      setDuration(0)
      setRotation(rotationRef.current)
    }
    finish(planned)
  }

  const runSequence = (draws: Draw[]) => {
    clearTimers()
    const ordered = [...draws].sort(
      (a, b) => (PRIZE_RARITY[a.prize] ?? 0) - (PRIZE_RARITY[b.prize] ?? 0)
    )
    setPlanned(ordered)
    setRevealed([])
    if (prefersReducedMotion() || prizes.length === 0) {
      finish(ordered)
      return
    }
    let index = 0
    const next = () => {
      if (!mounted.current) return
      const draw = ordered[index]
      const target = prizes.findIndex((prize) => prize.key === draw.prize)
      const last = index === ordered.length - 1
      // A single draw gets the long spin; a ten-draw ticks through quick stops
      // and slows down for the final, rarest prize.
      let milliseconds = 4200
      if (ordered.length > 1) milliseconds = last ? 2000 : 420
      spinTo(
        target < 0 ? 0 : target,
        milliseconds,
        last ? LAND_EASING : SPIN_EASING
      )
      timers.current.push(
        window.setTimeout(() => {
          if (!mounted.current) return
          setRevealed((previous) => [...previous, draw])
          sound.tick(last)
        }, milliseconds)
      )
      index++
      if (index < ordered.length) {
        timers.current.push(window.setTimeout(next, milliseconds + 100))
      } else {
        timers.current.push(
          window.setTimeout(() => finish(ordered), milliseconds + 350)
        )
      }
    }
    next()
  }

  const mutation = useMutation({
    mutationFn: async (count: number) => {
      const request = activityRequestKey(account.user_id, 'draw')
      const draws = await activityPost<Draw[]>('/draw', {
        request_key: request.key,
        count,
      })
      request.complete()
      return draws
    },
    onSuccess: async (draws) => {
      runSequence(draws)
      void winners.refetch()
      await props.onSuccess()
    },
    onError: (error) => {
      clearTimers()
      if (mounted.current) setSpinning(false)
      handleServerError(error)
    },
  })

  const start = (count: number) => {
    setResultOpen(false)
    setLastCount(count)
    // Drop the previous round so a rejected request never leaves stale
    // results on screen.
    setPlanned([])
    setRevealed([])
    setSpinning(true)
    mutation.mutate(count)
  }

  const drawsLeft = Math.max(0, rules.draw_limit - account.draw_count)
  const eligibilityCheckedToday = account.eligibility_date === props.data.date
  const drawPaused =
    !props.data.config.enabled || !props.data.config.draw_enabled
  let blocked = ''
  if (drawPaused) {
    blocked = t('Drawing is paused')
  } else if (eligibilityCheckedToday && !account.eligible) {
    blocked = t(
      'Recharge CNY {{amount}} in the last 7 days to unlock draws and redemptions',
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
  const busy = spinning || mutation.isPending
  const pityLeft = Math.max(0, rules.pity_after - account.pity)

  let hubLabel = t('Spin')
  let hubDetail = t('{{count}} points', { count: rules.draw_cost })
  if (busy) {
    hubLabel = planned.length > 1 ? `${revealed.length}/${planned.length}` : '…'
    hubDetail = t('Drawing…')
  }
  const againCount = lastCount > 1 ? rules.batch_size : 1
  const againDisabled = busy || !!(againCount > 1 ? tenBlocked : blocked)

  return (
    <div className='space-y-5'>
      <Celebration tier={celebration.tier} nonce={celebration.nonce} />
      <Card className='overflow-hidden'>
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
          <WinnerTicker data={winners.data} />

          <div className='grid items-center gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]'>
            <div className='space-y-3'>
              <PrizeWheel
                prizes={prizes}
                quotaPerBalance={props.data.config.quota_per_balance}
                rotation={rotation}
                duration={duration}
                easing={easing}
                spinning={busy}
                hubLabel={hubLabel}
                hubDetail={hubDetail}
                hubDisabled={busy || !!blocked}
                onHubClick={() => start(1)}
              />
            </div>

            <div className='space-y-4'>
              {/* Each stop lands here beside the wheel on desktop and right
                  under it on phones, so nobody scrolls to follow a ten-draw. */}
              {planned.length > 1 && (busy || revealed.length > 0) && (
                <div aria-live='polite' className='grid grid-cols-5 gap-1.5'>
                  {Array.from({ length: planned.length }, (_, index) => {
                    const draw = revealed[index]
                    return draw ? (
                      <PrizeMark key={draw.id} draw={draw} size='sm' />
                    ) : (
                      <div
                        key={`slot-${index}`}
                        aria-hidden
                        className='bg-muted/30 min-h-12 rounded-xl border border-dashed'
                      />
                    )
                  })}
                </div>
              )}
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
                <div className='flex items-center justify-between text-sm'>
                  <span className='text-muted-foreground'>
                    {t('Guarantee progress')}
                  </span>
                  <span
                    className={cn(
                      'font-medium',
                      pityLeft <= 5 && 'text-amber-600 dark:text-amber-400'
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
