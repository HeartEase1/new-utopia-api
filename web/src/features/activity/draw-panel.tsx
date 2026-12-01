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
import {
  Coins,
  Gift,
  Sparkles,
  Ticket,
  Trophy,
  Volume2,
  VolumeX,
  Wallet,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Dialog } from '@/components/dialog'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Progress } from '@/components/ui/progress'
import { toIntlLocale } from '@/i18n/languages'
import { formatQuotaWithCurrency } from '@/lib/currency'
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
import { prizeLabels } from './labels'
import { PrizeWheel } from './prize-wheel'
import { ActivityRecords } from './records'
import { useDrawSound } from './use-draw-sound'
import { WinnerTicker } from './winner-ticker'

const SPIN_EASING = 'cubic-bezier(0.15, 0.85, 0.12, 1)'
const LAND_EASING = 'cubic-bezier(0.22, 1.35, 0.36, 1)'

// Reveal order runs from the most common prize to the rarest, so the best
// result of a ten-draw comes last. The server has already decided every prize.
const RARITY: Record<string, number> = {
  none: 0,
  points50: 1,
  points100: 2,
  coins_small: 3,
  balance01: 4,
  coins_medium: 5,
  points200: 6,
  coins_large: 7,
  balance1: 8,
  balance10: 9,
}

function celebrationTier(prize: string) {
  if (prize === 'balance10') return 3
  if (prize === 'balance1' || prize === 'coins_large') return 2
  if (prize === 'none') return 0
  return 1
}

function prefersReducedMotion() {
  return (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

function PrizeMark(props: { draw: Draw; locale?: string }) {
  const { t } = useTranslation()
  const draw = props.draw
  const tier = celebrationTier(draw.prize)
  if (draw.prize === 'none') {
    return (
      <div className='bg-muted/40 flex min-h-20 flex-col items-center justify-center rounded-lg border border-dashed p-2 text-center'>
        <span className='text-muted-foreground text-lg'>✦</span>
        <span className='text-muted-foreground text-xs'>
          {t('Better luck next time')}
        </span>
      </div>
    )
  }
  let value = `+${formatNumber(draw.amount, props.locale)}`
  let unit = t('Points')
  let Icon = Sparkles
  if (draw.prize.startsWith('coins_')) {
    unit = t('Shop coins')
    Icon = Coins
  } else if (draw.quota > 0) {
    value = formatQuotaWithCurrency(draw.quota)
    unit = t('Balance')
    Icon = Wallet
  }
  return (
    <div
      className={cn(
        'flex min-h-20 flex-col items-center justify-center rounded-lg border p-2 text-center',
        tier >= 2
          ? 'border-amber-400 bg-amber-500/15 shadow-[0_0_18px_rgba(245,158,11,0.35)]'
          : 'bg-muted/30'
      )}
    >
      <Icon
        className={cn(
          'mb-1 size-4',
          tier >= 2 ? 'text-amber-500' : 'text-muted-foreground'
        )}
        aria-hidden
      />
      <span className='text-sm font-semibold tabular-nums'>{value}</span>
      <span className='text-muted-foreground text-[10px]'>{unit}</span>
    </div>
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
  const [phase, setPhase] = useState<'idle' | 'spinning' | 'done'>('idle')
  const [revealed, setRevealed] = useState<Draw[]>([])
  const [rulesOpen, setRulesOpen] = useState(false)
  const [celebration, setCelebration] = useState({ tier: 0, nonce: 0 })
  const rotationRef = useRef(0)
  const timers = useRef<number[]>([])
  const planned = useRef<Draw[]>([])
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

  // Always spin forward, and stop with the chosen sector under the pointer.
  const spinTo = (index: number, milliseconds: number, finalEasing: string) => {
    const step = 360 / Math.max(1, prizes.length)
    const target = (360 - index * step) % 360
    const current = rotationRef.current
    const delta = (((target - current) % 360) + 360) % 360
    const turns = milliseconds > 2000 ? 5 * 360 : 360
    rotationRef.current = current + turns + delta
    setDuration(milliseconds)
    setEasing(finalEasing)
    setRotation(rotationRef.current)
  }

  const finish = (draws: Draw[]) => {
    if (!mounted.current) return
    setPhase('done')
    const best = draws.reduce(
      (top, draw) =>
        (RARITY[draw.prize] ?? 0) > (RARITY[top.prize] ?? 0) ? draw : top,
      draws[0]
    )
    const tier = best ? celebrationTier(best.prize) : 0
    if (tier > 0) {
      setCelebration((previous) => ({
        tier,
        nonce: previous.nonce + 1,
      }))
      sound.win(tier)
    }
  }

  const revealAll = (draws: Draw[]) => {
    clearTimers()
    setRevealed(draws)
    const last = draws.reduce(
      (top, draw) =>
        (RARITY[draw.prize] ?? 0) > (RARITY[top.prize] ?? 0) ? draw : top,
      draws[0]
    )
    const target = prizes.findIndex((prize) => prize.key === last?.prize)
    if (target >= 0) {
      const step = 360 / Math.max(1, prizes.length)
      rotationRef.current = (360 - target * step) % 360
      setDuration(0)
      setRotation(rotationRef.current)
    }
    finish(draws)
  }

  const runSequence = (draws: Draw[]) => {
    clearTimers()
    const ordered = [...draws].sort(
      (a, b) => (RARITY[a.prize] ?? 0) - (RARITY[b.prize] ?? 0)
    )
    planned.current = ordered
    setPhase('spinning')
    setRevealed([])
    if (prefersReducedMotion() || prizes.length === 0) {
      revealAll(ordered)
      return
    }
    let index = 0
    const stepOnce = () => {
      if (!mounted.current) return
      const draw = ordered[index]
      const target = prizes.findIndex((prize) => prize.key === draw.prize)
      const last = index === ordered.length - 1
      let milliseconds = 3200
      if (ordered.length > 1) {
        milliseconds = last ? 1500 : 360
      }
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
        timers.current.push(window.setTimeout(stepOnce, milliseconds + 90))
      } else {
        timers.current.push(
          window.setTimeout(() => finish(ordered), milliseconds + 220)
        )
      }
    }
    stepOnce()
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
      if (mounted.current) setPhase('idle')
      handleServerError(error)
    },
  })

  const drawsLeft = Math.max(0, rules.draw_limit - account.draw_count)
  const eligibilityCheckedToday = account.eligibility_date === props.data.date
  const drawPaused =
    !props.data.config.enabled || !props.data.config.draw_enabled
  const eligibilityCNY = formatNumber(rules.eligibility_cents / 100, locale)
  let blocked = ''
  if (drawPaused) {
    blocked = t('Drawing is paused')
  } else if (eligibilityCheckedToday && !account.eligible) {
    blocked = t(
      'Recharge CNY {{amount}} in the last 7 days to unlock draws and redemptions',
      { amount: eligibilityCNY }
    )
  } else if (account.points < rules.draw_cost) {
    blocked = t('You need {{count}} points to draw', {
      count: rules.draw_cost,
    })
  } else if (drawsLeft === 0) {
    blocked = t('Daily draw limit reached')
  }
  let tenBlocked = blocked
  if (!tenBlocked && drawsLeft < rules.batch_size) {
    tenBlocked = t('A ten-draw needs {{count}} draws left today', {
      count: rules.batch_size,
    })
  }
  if (!tenBlocked && account.points < rules.draw_cost * rules.batch_size) {
    tenBlocked = t('A ten-draw needs {{count}} points', {
      count: formatNumber(rules.draw_cost * rules.batch_size, locale),
    })
  }
  const pityLeft = Math.max(0, rules.pity_after - account.pity)
  const spinning = phase === 'spinning'

  const wonPoints = revealed
    .filter((draw) => draw.prize.startsWith('points'))
    .reduce((sum, draw) => sum + draw.amount, 0)
  const wonCoins = revealed
    .filter((draw) => draw.prize.startsWith('coins_'))
    .reduce((sum, draw) => sum + draw.amount, 0)
  const wonQuota = revealed.reduce((sum, draw) => sum + draw.quota, 0)
  const slots = Math.max(revealed.length, planned.current.length)
  const showStrip = revealed.length > 0
  const isBatch = planned.current.length > 1

  return (
    <div className='space-y-5'>
      <Celebration tier={celebration.tier} nonce={celebration.nonce} />
      <Card className='overflow-hidden'>
        <CardHeader>
          <div className='flex flex-wrap items-start justify-between gap-3'>
            <div>
              <CardTitle className='flex items-center gap-2'>
                <Ticket className='size-5' aria-hidden />
                {t('Lucky draw')}
              </CardTitle>
              <p className='text-muted-foreground mt-1 text-sm'>
                {t(
                  'Recharge CNY {{amount}} in the last 7 days to unlock draws and redemptions for today.',
                  { amount: eligibilityCNY }
                )}
              </p>
            </div>
            <Button
              size='sm'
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
        </CardHeader>
        <CardContent className='space-y-5'>
          <WinnerTicker data={winners.data} />

          <PrizeWheel
            prizes={prizes}
            rotation={rotation}
            duration={duration}
            easing={easing}
            spinning={spinning}
            remaining={drawsLeft}
          />

          <div className='flex flex-wrap items-center justify-center gap-3'>
            <Button
              size='lg'
              className='min-w-40'
              disabled={mutation.isPending || spinning || !!blocked}
              onClick={() => mutation.mutate(1)}
            >
              <Gift className='size-4' aria-hidden />
              {t('Draw · {{count}} points', { count: rules.draw_cost })}
            </Button>
            <Button
              size='lg'
              className='disabled:from-muted disabled:to-muted min-w-40 bg-gradient-to-br from-amber-500 to-orange-600 text-white shadow-lg shadow-amber-500/30 hover:from-amber-500 hover:to-orange-500'
              disabled={mutation.isPending || spinning || !!tenBlocked}
              onClick={() => mutation.mutate(rules.batch_size)}
            >
              <Sparkles className='size-4' aria-hidden />
              {t('Draw ten times · {{count}} points', {
                count: formatNumber(rules.draw_cost * rules.batch_size, locale),
              })}
            </Button>
            {spinning && (
              <Button
                variant='outline'
                onClick={() => revealAll(planned.current)}
              >
                {t('Skip animation')}
              </Button>
            )}
          </div>

          {spinning && (
            <p className='text-center text-sm' aria-live='polite'>
              {t('Revealing {{current}} / {{total}}', {
                current: revealed.length,
                total: planned.current.length,
              })}
            </p>
          )}
          {!spinning && blocked && (
            <p className='text-muted-foreground text-sm' role='note'>
              {blocked}
            </p>
          )}
          {!spinning && !blocked && tenBlocked && (
            <p className='text-muted-foreground text-sm'>{tenBlocked}</p>
          )}

          <div className='flex flex-wrap items-center justify-between gap-2 text-sm'>
            <p>{t('{{count}} draws remaining today', { count: drawsLeft })}</p>
            <p className='text-muted-foreground'>
              {pityLeft <= 1
                ? t('Your next balance reward is guaranteed')
                : t('Guaranteed balance reward within {{count}} draws', {
                    count: pityLeft,
                  })}
            </p>
          </div>
          <Progress
            value={Math.min(100, (account.pity / rules.pity_after) * 100)}
            aria-label={t('Guarantee progress')}
          />

          {showStrip && (
            <div className='space-y-3' aria-live='polite'>
              <div
                className={cn(
                  'grid gap-2',
                  isBatch ? 'grid-cols-2 sm:grid-cols-5' : 'grid-cols-1'
                )}
              >
                {Array.from({ length: slots }, (_, index) => {
                  const draw = revealed[index]
                  if (!draw) {
                    return (
                      <div
                        key={`slot-${index}`}
                        aria-hidden
                        className='bg-muted/20 flex min-h-20 items-center justify-center rounded-lg border border-dashed'
                      >
                        <Ticket className='text-muted-foreground/40 size-5' />
                      </div>
                    )
                  }
                  return <PrizeMark key={draw.id} draw={draw} locale={locale} />
                })}
              </div>
              {phase === 'done' && (
                <div
                  role='status'
                  className='bg-muted/40 flex flex-wrap items-center justify-center gap-4 rounded-lg border px-3 py-2 text-sm'
                >
                  <span className='text-muted-foreground'>
                    {t('This round')}
                  </span>
                  {wonPoints > 0 && (
                    <span className='font-medium tabular-nums'>
                      +{formatNumber(wonPoints, locale)} {t('Points')}
                    </span>
                  )}
                  {wonCoins > 0 && (
                    <span className='font-medium tabular-nums'>
                      +{formatNumber(wonCoins, locale)} {t('Shop coins')}
                    </span>
                  )}
                  {wonQuota > 0 && (
                    <span className='font-medium tabular-nums'>
                      +{formatQuotaWithCurrency(wonQuota)}
                    </span>
                  )}
                  {wonPoints === 0 && wonCoins === 0 && wonQuota === 0 && (
                    <span className='text-muted-foreground'>
                      {t('Better luck next time')}
                    </span>
                  )}
                </div>
              )}
            </div>
          )}

          <Dialog
            open={rulesOpen}
            onOpenChange={setRulesOpen}
            title={t('Draw rules and probabilities')}
            trigger={
              <Button variant='outline'>
                <Trophy className='size-4' aria-hidden />
                {t('Draw rules and probabilities')}
              </Button>
            }
            description={t(
              'Wheel segments represent prizes, not their probabilities.'
            )}
          >
            <ul className='mb-4 divide-y'>
              {prizes.map((prize) => (
                <li
                  key={prize.key}
                  className='flex justify-between gap-4 py-2 text-sm'
                >
                  <span>{t(prizeLabels[prize.key] ?? prize.key)}</span>
                  <span className='tabular-nums'>
                    {formatNumber(prize.weight / 100, locale)}%
                  </span>
                </li>
              ))}
            </ul>
            <p className='text-muted-foreground text-xs'>
              {t(
                'A 1 or 10 balance prize resets the guarantee. On the guaranteed draw, 10 balance has a {{chance}}% chance and all other results award 1 balance. Coin bags open automatically with equal chances for each amount.',
                {
                  chance: formatNumber(
                    (prizes.find((prize) => prize.key === 'balance10')
                      ?.weight ?? 0) / 100,
                    locale
                  ),
                }
              )}
            </p>
            <p className='text-muted-foreground mt-2 text-xs'>
              {t(
                'Prizes are decided before the wheel stops. A ten-draw charges all ten draws together.'
              )}
            </p>
          </Dialog>
        </CardContent>
      </Card>
      <ActivityRecords kind='draws' compact />
    </div>
  )
}
