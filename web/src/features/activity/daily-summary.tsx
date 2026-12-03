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
import { useTranslation } from 'react-i18next'

import { ErrorState } from '@/components/error-state'
import { LoadingState } from '@/components/loading-state'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'
import { getServerErrorMessage } from '@/lib/server-error-message'
import { useAuthStore } from '@/stores/auth-store'

import { activityGet, type ActivityConfig } from './api'

type DailySummary = {
  date: string
  updated_at: number
  points: number
  coins: number
  pending_orders: number
  draws: { guaranteed: boolean; count: number; quota: number }[]
}

export function ActivityDailySummary(props: { config: ActivityConfig }) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const userId = useAuthStore((s) => s.auth.user?.id)
  const query = useQuery({
    queryKey: ['activity', 'daily-summary', userId],
    queryFn: () => activityGet<DailySummary>('/admin/daily-summary'),
    staleTime: 60_000,
  })
  const data = query.data
  const quotaPerBalance = props.config.quota_per_balance || 1
  const balance =
    (data?.draws ?? []).reduce((sum, row) => sum + row.quota, 0) /
    quotaPerBalance
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('Today’s activity issuance')}</CardTitle>
      </CardHeader>
      <CardContent className='space-y-3'>
        {query.isPending && <LoadingState />}
        {query.isError && (
          <ErrorState
            description={getServerErrorMessage(query.error)}
            onRetry={() => void query.refetch()}
          />
        )}
        {data && (
          <>
            <p className='text-muted-foreground text-xs'>
              {data.date} · {t('Beijing time')} ·{' '}
              {new Date(data.updated_at * 1000).toLocaleTimeString(locale)}
            </p>
            <div className='grid grid-cols-2 gap-3 sm:grid-cols-4'>
              {[
                {
                  label: t('API balance'),
                  value: balance,
                  budget: props.config.budget_balance,
                },
                {
                  label: t('Points'),
                  value: data.points,
                  budget: props.config.budget_points,
                },
                {
                  label: t('Shop coins'),
                  value: data.coins,
                  budget: props.config.budget_coins,
                },
                {
                  label: t('Pending redemptions'),
                  value: data.pending_orders,
                  budget: 0,
                },
              ].map((item) => (
                <div key={item.label} className='rounded-lg border p-3'>
                  <p className='text-muted-foreground text-sm'>{item.label}</p>
                  <p className='text-xl font-semibold'>
                    {formatNumber(item.value, locale)}
                  </p>
                  {!!item.budget && item.value >= item.budget && (
                    <p
                      role='alert'
                      className='text-sm text-amber-700 dark:text-amber-400'
                    >
                      {t('Daily warning threshold reached')}
                    </p>
                  )}
                </div>
              ))}
            </div>
            {data.draws.map((row) => (
              <p key={String(row.guaranteed)} className='text-sm'>
                {row.guaranteed ? t('Guaranteed prize') : t('Ordinary draws')}:{' '}
                {formatNumber(row.count, locale)} · {t('API balance')}:{' '}
                {formatNumber(row.quota / quotaPerBalance, locale)}
              </p>
            ))}
            <p className='text-muted-foreground text-xs'>
              {t(
                'Issuance totals exclude returned redemption coins. Cached for one minute; warnings do not pause activities.'
              )}
            </p>
          </>
        )}
      </CardContent>
    </Card>
  )
}
