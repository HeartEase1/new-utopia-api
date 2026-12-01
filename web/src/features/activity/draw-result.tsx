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
import { useTranslation } from 'react-i18next'

import { Dialog } from '@/components/dialog'
import { Button } from '@/components/ui/button'
import { toIntlLocale } from '@/i18n/languages'
import { formatQuotaWithCurrency } from '@/lib/currency'
import { formatNumber } from '@/lib/format'
import { cn } from '@/lib/utils'

import type { Draw } from './api'
import { prizeLabels } from './labels'
import { bestDraw, celebrationTier } from './prize-rarity'

function prizeValue(draw: Draw, locale: string | undefined) {
  if (draw.quota > 0) return formatQuotaWithCurrency(draw.quota)
  return `+${formatNumber(draw.amount, locale)}`
}

export function RevealRays(props: { className?: string }) {
  return (
    <div
      aria-hidden
      className={cn(
        'activity-rays pointer-events-none absolute rounded-full bg-[repeating-conic-gradient(from_0deg,rgba(251,191,36,0.5)_0deg_5deg,transparent_5deg_18deg)] [mask-image:radial-gradient(circle,black_10%,transparent_68%)]',
        props.className
      )}
    />
  )
}

export function PrizeMark(props: { draw: Draw; size?: 'sm' | 'md' | 'lg' }) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const draw = props.draw
  const size = props.size ?? 'md'
  const tier = celebrationTier(draw.prize)
  let unit = t('Points')
  let Icon = Sparkles
  if (draw.prize.startsWith('coins_')) {
    unit = t('Shop coins')
    Icon = Coins
  } else if (draw.quota > 0) {
    unit = t('Balance')
    Icon = Wallet
  }
  return (
    <div
      title={t(prizeLabels[draw.prize] ?? draw.prize)}
      className={cn(
        'flex flex-col items-center justify-center rounded-xl border text-center',
        size === 'sm' && 'min-h-12 p-1',
        size === 'md' && 'min-h-20 p-2',
        size === 'lg' && 'min-h-36 p-4',
        tier >= 2 &&
          'border-amber-400 bg-gradient-to-b from-amber-100 to-amber-200 text-amber-950 shadow-[0_0_18px_rgba(245,158,11,0.45)] dark:from-amber-400/25 dark:to-amber-600/25 dark:text-amber-100',
        tier === 1 && 'bg-violet-500/10 border-violet-500/30',
        tier === 0 && 'bg-muted/40 text-muted-foreground border-dashed'
      )}
    >
      {draw.prize === 'none' ? (
        <span className={cn(size === 'lg' ? 'text-base' : 'text-xs')}>
          {t('Better luck next time')}
        </span>
      ) : (
        <>
          <Icon
            className={cn(
              size === 'lg' ? 'mb-2 size-8' : 'mb-0.5 size-4',
              tier >= 2 ? 'text-amber-600' : 'text-violet-500'
            )}
            aria-hidden
          />
          <span
            className={cn(
              'font-bold tabular-nums',
              size === 'lg' && 'text-3xl',
              size === 'md' && 'text-sm',
              size === 'sm' && 'text-xs'
            )}
          >
            {prizeValue(draw, locale)}
          </span>
          {size !== 'sm' && (
            <span
              className={cn(
                'opacity-75',
                size === 'lg' ? 'text-sm' : 'text-[10px]'
              )}
            >
              {unit}
            </span>
          )}
        </>
      )}
      {draw.guaranteed && size !== 'sm' && (
        <span className='mt-1 rounded-full bg-amber-500 px-1.5 text-[10px] font-semibold text-white'>
          {t('Guaranteed prize')}
        </span>
      )}
    </div>
  )
}

export function DrawResultDialog(props: {
  draws: Draw[]
  open: boolean
  onOpenChange: (open: boolean) => void
  againLabel: string
  againDisabled: boolean
  onAgain: () => void
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const draws = props.draws
  const best = bestDraw(draws)
  const points = draws
    .filter((draw) => draw.prize.startsWith('points'))
    .reduce((sum, draw) => sum + draw.amount, 0)
  const coins = draws
    .filter((draw) => draw.prize.startsWith('coins_'))
    .reduce((sum, draw) => sum + draw.amount, 0)
  const quota = draws.reduce((sum, draw) => sum + draw.quota, 0)
  const won = points > 0 || coins > 0 || quota > 0
  const bestTier = best ? celebrationTier(best.prize) : 0
  let title = t('Better luck next time')
  if (bestTier >= 2) title = t('Big win!')
  else if (won) title = t('You won')
  return (
    <Dialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={<span className='block text-center text-xl'>{title}</span>}
      contentClassName='sm:max-w-lg'
      footer={
        <div className='flex w-full gap-2'>
          <Button
            variant='outline'
            className='flex-1'
            onClick={() => props.onOpenChange(false)}
          >
            {t('Collect')}
          </Button>
          <Button
            className='flex-1'
            disabled={props.againDisabled}
            onClick={props.onAgain}
          >
            {props.againLabel}
          </Button>
        </div>
      }
    >
      <div className='space-y-4'>
        {draws.length === 1 && draws[0] ? (
          <div className='relative flex justify-center py-2'>
            {bestTier >= 2 && <RevealRays className='size-56' />}
            <div
              className={cn(
                'relative w-full',
                bestTier >= 2 && 'activity-reveal'
              )}
            >
              <PrizeMark draw={draws[0]} size='lg' />
            </div>
          </div>
        ) : (
          <div className='grid grid-cols-5 gap-2'>
            {draws.map((draw) => (
              <PrizeMark key={draw.id} draw={draw} />
            ))}
          </div>
        )}
        <div
          role='status'
          className='bg-muted/40 flex flex-wrap items-center justify-center gap-x-4 gap-y-1 rounded-lg px-3 py-2 text-sm'
        >
          <span className='text-muted-foreground'>{t('This round')}</span>
          {points > 0 && (
            <span className='font-semibold tabular-nums'>
              +{formatNumber(points, locale)} {t('Points')}
            </span>
          )}
          {coins > 0 && (
            <span className='font-semibold tabular-nums'>
              +{formatNumber(coins, locale)} {t('Shop coins')}
            </span>
          )}
          {quota > 0 && (
            <span className='font-semibold tabular-nums'>
              +{formatQuotaWithCurrency(quota)} {t('Balance')}
            </span>
          )}
          {!won && (
            <span className='text-muted-foreground'>
              {t('Better luck next time')}
            </span>
          )}
        </div>
      </div>
    </Dialog>
  )
}
