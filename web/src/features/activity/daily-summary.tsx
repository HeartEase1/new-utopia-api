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
import { zodResolver } from '@hookform/resolvers/zod'
import { useQuery } from '@tanstack/react-query'
import { Search } from 'lucide-react'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'

import { ErrorState } from '@/components/error-state'
import { LoadingState } from '@/components/loading-state'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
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
  holdings: Holdings
}

type Holdings = { points: number; coins: number }
type UserHoldings = Holdings & { user_id: number; username: string }

const userHoldingsSchema = z.object({
  userId: z
    .string()
    .trim()
    .regex(/^[1-9]\d*$/)
    .refine((value) => Number.isSafeInteger(Number(value))),
})

function HoldingsValues(props: { data: Holdings; locale: string | undefined }) {
  const { t } = useTranslation()
  return (
    <dl className='grid grid-cols-2 gap-3'>
      <div className='min-w-0'>
        <dt className='text-muted-foreground text-sm'>{t('Points')}</dt>
        <dd className='text-xl font-semibold break-words'>
          {formatNumber(props.data.points, props.locale)}
        </dd>
      </div>
      <div className='min-w-0'>
        <dt className='text-muted-foreground text-sm'>{t('Shop coins')}</dt>
        <dd className='text-xl font-semibold break-words'>
          {formatNumber(props.data.coins, props.locale)}
        </dd>
      </div>
    </dl>
  )
}

export function ActivityUserHoldings() {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const adminId = useAuthStore((s) => s.auth.user?.id)
  const [target, setTarget] = useState('')
  const form = useForm<z.infer<typeof userHoldingsSchema>>({
    resolver: zodResolver(userHoldingsSchema),
    defaultValues: { userId: '' },
  })
  const query = useQuery({
    queryKey: ['activity', 'admin', 'user-holdings', adminId, target],
    queryFn: () =>
      activityGet<UserHoldings>('/admin/user-holdings', { user_id: target }),
    enabled: !!target,
    retry: false,
    refetchOnWindowFocus: false,
    meta: { errorToast: false },
  })
  const invalid = !!form.formState.errors.userId
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('User activity balances')}</CardTitle>
      </CardHeader>
      <CardContent className='space-y-4'>
        <form
          className='space-y-2'
          onSubmit={form.handleSubmit(({ userId }) => {
            if (userId === target) {
              void query.refetch()
            } else {
              setTarget(userId)
            }
          })}
        >
          <Label htmlFor='activity-holdings-user'>{t('User ID')}</Label>
          <div className='flex flex-wrap items-center gap-2'>
            <Input
              id='activity-holdings-user'
              className='w-full sm:w-52'
              inputMode='numeric'
              maxLength={16}
              aria-invalid={invalid}
              aria-describedby={invalid ? 'activity-holdings-error' : undefined}
              {...form.register('userId')}
            />
            <Button type='submit' disabled={query.isFetching}>
              <Search aria-hidden='true' />
              {t('Search')}
            </Button>
          </div>
          {invalid && (
            <p
              id='activity-holdings-error'
              role='alert'
              className='text-destructive text-sm'
            >
              {t('Invalid parameters')}
            </p>
          )}
        </form>
        {query.isFetching && (
          <LoadingState size='sm' inline message={t('Loading...')} />
        )}
        {!query.isFetching && query.isError && (
          <ErrorState
            className='min-h-0'
            description={getServerErrorMessage(query.error)}
            onRetry={() => void query.refetch()}
          />
        )}
        {!query.isFetching && !query.isError && query.data && (
          <div className='space-y-2'>
            <p className='text-sm font-medium break-words'>
              {query.data.username} · #{query.data.user_id}
            </p>
            <HoldingsValues data={query.data} locale={locale} />
          </div>
        )}
      </CardContent>
    </Card>
  )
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
            {data.holdings && (
              <section
                className='space-y-2 border-t pt-3'
                aria-labelledby='activity-sitewide-holdings'
              >
                <h3
                  id='activity-sitewide-holdings'
                  className='text-sm font-medium'
                >
                  {t('Sitewide activity balances')}
                </h3>
                <HoldingsValues data={data.holdings} locale={locale} />
              </section>
            )}
          </>
        )}
      </CardContent>
    </Card>
  )
}
