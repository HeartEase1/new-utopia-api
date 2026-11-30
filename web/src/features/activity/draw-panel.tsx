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
import { useMutation } from '@tanstack/react-query'
import { Coins, Gift, Sparkles, Ticket, Wallet, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Progress } from '@/components/ui/progress'
import { toIntlLocale } from '@/i18n/languages'
import { formatQuotaWithCurrency } from '@/lib/currency'
import { formatNumber } from '@/lib/format'
import { cn } from '@/lib/utils'

import {
  activityPost,
  activityRequestKey,
  type ActivityStatus,
  type Draw,
  type Prize,
} from './api'
import { prizeLabels } from './labels'
import { ActivityRecords } from './records'

function prefersReducedMotion() {
  return (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

function PrizeIcon(props: { prize: Prize }) {
  const className = 'mb-2 size-5'
  if (props.prize.key === 'none') {
    return <X className={cn(className, 'text-muted-foreground')} aria-hidden />
  }
  if (props.prize.asset === 'coins') {
    return <Coins className={cn(className, 'text-amber-500')} aria-hidden />
  }
  if (props.prize.asset === 'balance') {
    return <Wallet className={cn(className, 'text-emerald-500')} aria-hidden />
  }
  return <Sparkles className={cn(className, 'text-amber-500')} aria-hidden />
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
  const [index, setIndex] = useState(0)
  const [landed, setLanded] = useState<string | null>(null)
  const [spinning, setSpinning] = useState(false)
  const [result, setResult] = useState<Draw | null>(null)
  const indexRef = useRef(0)
  const idleTimer = useRef<number | null>(null)
  const stepTimers = useRef<number[]>([])

  const stopAnimation = () => {
    if (idleTimer.current !== null) {
      window.clearInterval(idleTimer.current)
      idleTimer.current = null
    }
    stepTimers.current.forEach((timer) => window.clearTimeout(timer))
    stepTimers.current = []
  }
  useEffect(() => stopAnimation, [])

  const moveTo = (next: number) => {
    indexRef.current = next
    setIndex(next)
  }

  // The highlight starts cycling the moment the button is pressed, so the
  // result is decided by the server while the interface is already in motion.
  const startSpin = () => {
    stopAnimation()
    setResult(null)
    setLanded(null)
    setSpinning(true)
    if (prefersReducedMotion() || prizes.length === 0) return
    idleTimer.current = window.setInterval(() => {
      moveTo((indexRef.current + 1) % prizes.length)
    }, 70)
  }

  const finishSpin = (draw: Draw) => {
    stopAnimation()
    const target = prizes.findIndex((prize) => prize.key === draw.prize)
    const reveal = () => {
      setLanded(draw.prize)
      setResult(draw)
      setSpinning(false)
    }
    if (target < 0 || prefersReducedMotion()) {
      if (target >= 0) moveTo(target)
      reveal()
      return
    }
    const delta = (target - indexRef.current + prizes.length) % prizes.length
    const steps = prizes.length + delta
    let step = 0
    let delay = 55
    const advance = () => {
      moveTo((indexRef.current + 1) % prizes.length)
      step++
      if (step >= steps) {
        reveal()
        return
      }
      if (steps - step <= 6) delay = Math.min(260, delay + 35)
      stepTimers.current.push(window.setTimeout(advance, delay))
    }
    stepTimers.current.push(window.setTimeout(advance, delay))
  }

  const mutation = useMutation({
    mutationFn: async () => {
      const request = activityRequestKey(account.user_id, 'draw')
      const draw = await activityPost<Draw>('/draw', {
        request_key: request.key,
      })
      request.complete()
      return draw
    },
    onSuccess: async (draw) => {
      finishSpin(draw)
      await props.onSuccess()
    },
    onError: () => {
      stopAnimation()
      setSpinning(false)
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
  const pityLeft = Math.max(0, rules.pity_after - account.pity)

  return (
    <div className='space-y-5'>
      <Card className='overflow-hidden'>
        <CardHeader>
          <CardTitle className='flex items-center gap-2'>
            <Ticket className='size-5' aria-hidden />
            {t('Lucky draw')}
          </CardTitle>
          <p className='text-muted-foreground text-sm'>
            {t(
              'Recharge CNY {{amount}} in the last 7 days to unlock draws and redemptions for today.',
              { amount: eligibilityCNY }
            )}
          </p>
        </CardHeader>
        <CardContent className='space-y-5'>
          <div
            role='list'
            aria-label={t('Prize pool')}
            className='grid grid-cols-2 gap-2 sm:grid-cols-5'
          >
            {prizes.map((prize, prizeIndex) => {
              const active = spinning && index === prizeIndex
              const isLanded = !spinning && landed === prize.key
              return (
                <div
                  key={prize.key}
                  role='listitem'
                  data-active={active || undefined}
                  className={cn(
                    'bg-muted/30 rounded-xl border p-3 transition-all duration-150',
                    active &&
                      'border-amber-500 bg-amber-500/10 scale-[1.04] shadow-md',
                    isLanded &&
                      'border-amber-500 bg-amber-500/15 ring-2 ring-amber-400'
                  )}
                >
                  <PrizeIcon prize={prize} />
                  <p className='text-sm font-medium'>
                    {t(prizeLabels[prize.key] ?? prize.key)}
                  </p>
                  <p className='text-muted-foreground mt-1 text-xs'>
                    {formatNumber(prize.weight / 100, locale)}%
                    {prize.asset === 'coins' && ` · ${prize.min}–${prize.max}`}
                  </p>
                </div>
              )
            })}
          </div>

          <div className='flex flex-wrap items-center gap-3'>
            <Button
              size='lg'
              disabled={mutation.isPending || spinning || !!blocked}
              onClick={() => {
                startSpin()
                mutation.mutate()
              }}
            >
              {spinning ? (
                t('Drawing…')
              ) : (
                <>
                  <Gift className='size-4' aria-hidden />
                  {t('Draw · {{count}} points', { count: rules.draw_cost })}
                </>
              )}
            </Button>
            <p className='text-sm'>
              {t('{{count}} draws remaining today', { count: drawsLeft })}
            </p>
            <p className='text-muted-foreground text-sm'>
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
          {blocked && (
            <p className='text-muted-foreground text-sm' role='note'>
              {blocked}
            </p>
          )}
          <p className='text-muted-foreground text-xs'>
            {t(
              'A 1 or 10 balance prize resets the guarantee. On the guaranteed draw, 10 balance has a {{chance}}% chance and all other results award 1 balance. Coin bags open automatically with equal chances for each amount.',
              {
                chance: formatNumber(
                  (prizes.find((prize) => prize.key === 'balance10')?.weight ??
                    0) / 100,
                  locale
                ),
              }
            )}
          </p>
          <div aria-live='polite'>
            {result && (
              <div
                role='status'
                className='rounded-xl border border-amber-500/40 bg-amber-500/10 p-4'
              >
                <p className='text-muted-foreground text-xs'>
                  {result.guaranteed ? t('Guaranteed prize') : t('You drew')}
                </p>
                <p className='text-lg font-semibold'>
                  {t(prizeLabels[result.prize] ?? result.prize)}
                </p>
                {result.prize.startsWith('coins_') && (
                  <p className='text-sm'>
                    {t('{{count}} shop coins', { count: result.amount })}
                  </p>
                )}
                {result.prize.startsWith('balance') && result.quota > 0 && (
                  <p className='text-sm'>
                    {formatQuotaWithCurrency(result.quota)}
                  </p>
                )}
              </div>
            )}
          </div>
        </CardContent>
      </Card>
      <ActivityRecords kind='draws' compact />
    </div>
  )
}
