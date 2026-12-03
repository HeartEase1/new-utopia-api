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
import { ScrollText } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Dialog } from '@/components/dialog'
import { Button } from '@/components/ui/button'
import { toIntlLocale } from '@/i18n/languages'
import { formatQuotaWithCurrency } from '@/lib/currency'
import { formatNumber } from '@/lib/format'

import type { ActivityStatus } from './api'
import { prizeLabels } from './labels'

// Every rule the server enforces on a draw is listed here, with the numbers
// taken from the server's own rules so the text cannot drift from behaviour.
export function DrawRules(props: { data: ActivityStatus }) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const [open, setOpen] = useState(false)
  const rules = props.data.rules
  const prizes = props.data.prizes
  const quotaPerBalance = props.data.config.quota_per_balance
  const jackpotChance = formatNumber(
    (prizes.find((prize) => prize.key === 'balance10')?.weight ?? 0) / 100,
    locale
  )
  const items = [
    t(
      'Base probabilities exclude the guarantee. Guaranteed draws increase the actual balance payout rate.'
    ),
    t(
      'Eligibility: recharge at least CNY {{amount}} in the last 7 days. USD payments count at the site exchange rate. Once confirmed, eligibility lasts until midnight Beijing time.',
      { amount: formatNumber(rules.eligibility_cents / 100, locale) }
    ),
    t(
      'Cost: each draw uses {{cost}} points. A ten-draw uses {{batchCost}} points and counts as 10 draws.',
      {
        cost: rules.draw_cost,
        batchCost: formatNumber(rules.draw_cost * rules.batch_size, locale),
      }
    ),
    t('Limit: up to {{count}} draws per day, reset at midnight Beijing time.', {
      count: rules.draw_limit,
    }),
    t(
      'Points come from daily check-in and recharges; every CNY 1 recharged earns {{count}} points.',
      { count: rules.points_per_cny }
    ),
    t(
      'Guarantee: if your last {{count}} draws had no 1 or 10 balance prize, the next draw awards one. It is 10 balance at the usual {{chance}}% chance, otherwise 1 balance. Winning either prize restarts the count.',
      { count: rules.pity_after - 1, chance: jackpotChance }
    ),
    quotaPerBalance > 0
      ? t(
          'Delivery: points and shop coins go to your activity account at once. Balance prizes are added to your API wallet at once; 1 balance equals {{amount}}.',
          { amount: formatQuotaWithCurrency(quotaPerBalance) }
        )
      : t(
          'Delivery: points and shop coins go to your activity account at once. Balance prizes are added to your API wallet at once.'
        ),
    t(
      'Coin bags open automatically; every amount in the range is equally likely.'
    ),
    t(
      'Fairness: the server decides each prize before the wheel stops. Sector size does not reflect probability. A ten-draw is charged and awarded as a whole.'
    ),
  ]
  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      title={t('Draw rules and probabilities')}
      trigger={
        <Button variant='outline' size='sm'>
          <ScrollText className='size-4' aria-hidden />
          {t('Draw rules and probabilities')}
        </Button>
      }
    >
      <div className='space-y-5'>
        <ol className='list-decimal space-y-2 pl-5 text-sm leading-relaxed'>
          {items.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ol>
        <div>
          <p className='mb-2 text-sm font-medium'>{t('Prize probabilities')}</p>
          <ul className='divide-y rounded-lg border'>
            {prizes.map((prize) => (
              <li
                key={prize.key}
                className='flex justify-between gap-4 px-3 py-2 text-sm'
              >
                <span>
                  {t(prizeLabels[prize.key] ?? prize.key)}
                  {prize.asset === 'coins' && (
                    <span className='text-muted-foreground'>
                      {' '}
                      ({prize.min}–{prize.max})
                    </span>
                  )}
                </span>
                <span className='tabular-nums'>
                  {formatNumber(prize.weight / 100, locale)}%
                </span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </Dialog>
  )
}
