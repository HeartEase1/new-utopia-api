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
import { Trophy } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { toIntlLocale } from '@/i18n/languages'
import { formatQuotaWithCurrency } from '@/lib/currency'
import { formatNumber } from '@/lib/format'

import type { Winner, Winners } from './api'
import { prizeLabels } from './labels'

function WinnerRow(props: { winner: Winner; locale?: string }) {
  const { t } = useTranslation()
  const winner = props.winner
  let detail = t(prizeLabels[winner.prize] ?? winner.prize)
  if (winner.prize.startsWith('coins_')) {
    detail = t('{{count}} shop coins', { count: winner.amount })
  } else if (winner.quota > 0) {
    detail = formatQuotaWithCurrency(winner.quota)
  }
  return (
    <span className='inline-flex items-center gap-1.5 text-sm whitespace-nowrap'>
      <span className='text-muted-foreground'>{winner.name}</span>
      <span className='text-amber-600 dark:text-amber-400'>·</span>
      <span className='font-medium'>{detail}</span>
    </span>
  )
}

// Only real, server-masked wins are shown, and only from the last 30 days.
// Few wins stay still instead of looping fast, which would fake activity.
export function WinnerTicker(props: { data?: Winners }) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const winners = props.data?.winners ?? []
  if (winners.length === 0) {
    const count = props.data?.balance_count ?? 0
    return count > 0 ? (
      <div className='bg-muted/40 text-muted-foreground flex items-center gap-2 rounded-lg border px-3 py-2 text-sm'>
        <Trophy className='size-4 text-amber-500' aria-hidden />
        {t('Balance rewards sent in the last 30 days: {{count}}', {
          count: formatNumber(count, locale),
        })}
      </div>
    ) : null
  }
  const row = winners.map((winner) => (
    <WinnerRow key={winner.id} winner={winner} locale={locale} />
  ))
  if (winners.length <= 3) {
    return (
      <div className='bg-muted/40 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border px-3 py-2'>
        <span className='text-muted-foreground inline-flex items-center gap-1.5 text-xs font-medium'>
          <Trophy className='size-3.5 text-amber-500' aria-hidden />
          {t('Recent big wins')}
        </span>
        {row}
      </div>
    )
  }
  return (
    <div className='bg-muted/40 flex items-center gap-3 rounded-lg border px-3 py-2'>
      <span className='text-muted-foreground inline-flex shrink-0 items-center gap-1.5 text-xs font-medium'>
        <Trophy className='size-3.5 text-amber-500' aria-hidden />
        {t('Recent big wins')}
      </span>
      {/* The track scrolls inside its own clipped viewport, so names never
          slide underneath the label; both edges fade out. */}
      <div className='min-w-0 flex-1 overflow-hidden [mask-image:linear-gradient(to_right,transparent,black_24px,black_calc(100%-24px),transparent)]'>
        <div className='activity-marquee flex w-max'>
          <div className='flex shrink-0 gap-8 pr-8'>{row}</div>
          <div className='flex shrink-0 gap-8 pr-8' aria-hidden>
            {row}
          </div>
        </div>
      </div>
    </div>
  )
}
