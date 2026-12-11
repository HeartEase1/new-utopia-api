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
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CalendarDays, Coins, Sparkles } from 'lucide-react'
import { useCallback, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ErrorState } from '@/components/error-state'
import { SectionPageLayout } from '@/components/layout'
import { LoadingState } from '@/components/loading-state'
import { Turnstile } from '@/components/turnstile'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useStatus } from '@/hooks/use-status'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'
import { getServerErrorMessage } from '@/lib/server-error-message'
import { cn } from '@/lib/utils'
import { useAuthStore } from '@/stores/auth-store'

import { ActivityAdmin } from './admin'
import {
  activityGet,
  activityPost,
  type ActivityAccount,
  type ActivityStatus,
} from './api'
import { DrawPanel } from './draw-panel'
import { ActivityRecords } from './records'
import { ActivityShop } from './shop'

export function ActivityCenter() {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const user = useAuthStore((s) => s.auth.user)
  const queryClient = useQueryClient()
  const [selectedTab, setTab] = useState('checkin')
  const [asset, setAsset] = useState('points')
  const query = useQuery({
    queryKey: ['activity', 'status', user?.id],
    queryFn: () => activityGet<ActivityStatus>(''),
    staleTime: 30_000,
  })
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: ['activity'] })
  if (query.isPending) return <LoadingState />
  if (query.isError) {
    return (
      <ErrorState
        description={getServerErrorMessage(query.error)}
        onRetry={() => void query.refetch()}
      />
    )
  }
  const data = query.data
  const tab =
    data.group_allowed || selectedTab === 'admin' ? selectedTab : 'records'
  const eligibilityCNY = formatNumber(
    data.rules.eligibility_cents / 100,
    locale
  )
  return (
    <SectionPageLayout>
      <SectionPageLayout.Title>{t('Activity center')}</SectionPageLayout.Title>
      <SectionPageLayout.Content>
        <div className='space-y-6'>
          <div className='grid grid-cols-2 gap-3'>
            {[
              {
                key: 'points',
                name: 'Points',
                value: data.account.points,
                icon: Sparkles,
              },
              {
                key: 'coins',
                name: 'Shop coins',
                value: data.account.coins,
                icon: Coins,
              },
            ].map((item) => (
              <Button
                key={item.key}
                variant='outline'
                className='h-auto justify-start rounded-xl p-3 sm:p-5'
                onClick={() => {
                  setAsset(item.key)
                  setTab('records')
                }}
              >
                <item.icon className='mr-2 size-5 text-amber-500' aria-hidden />
                <span className='space-y-1 text-left'>
                  <span className='text-muted-foreground block text-xs'>
                    {t(item.name)}
                  </span>
                  <span className='block text-xl font-semibold tabular-nums sm:text-2xl'>
                    {formatNumber(item.value, locale)}
                  </span>
                </span>
              </Button>
            ))}
          </div>
          <p className='text-muted-foreground text-sm'>
            {t(
              'Points are for draws; shop coins are for products. Balance prizes go to your API wallet.'
            )}
          </p>
          {data.group_allowed ? (
            <>
              <div className='flex flex-wrap items-center gap-2'>
                {!data.config.enabled && (
                  <Badge variant='secondary'>{t('Activity is paused')}</Badge>
                )}
                {data.config.enabled &&
                  data.account.eligibility_date === data.date &&
                  data.account.eligible && (
                    <Badge>
                      {t('Eligible for draws and redemptions today')}
                    </Badge>
                  )}
                {data.config.enabled &&
                  data.account.eligibility_date === data.date &&
                  !data.account.eligible && (
                    <p className='text-muted-foreground text-sm'>
                      {t(
                        'Add CNY {{amount}} in eligible wallet funding in the last 7 days to unlock draws and redemptions',
                        { amount: eligibilityCNY }
                      )}
                    </p>
                  )}
                <p className='text-muted-foreground hidden text-sm sm:block'>
                  {t('Every CNY 1 recharged earns {{count}} points', {
                    count: data.rules.points_per_cny,
                  })}
                </p>
              </div>
              <p className='text-muted-foreground text-xs'>
                {data.account.eligibility_date === data.date &&
                data.account.eligibility_cents != null
                  ? t(
                      'Last eligibility check: CNY {{paid}} / {{required}} in eligible funding. Once qualified, access lasts until Beijing midnight.',
                      {
                        paid: formatNumber(
                          data.account.eligibility_cents / 100,
                          locale
                        ),
                        required: eligibilityCNY,
                      }
                    )
                  : t(
                      'Eligibility is checked on your first draw or redemption. Qualified access lasts until Beijing midnight. New eligible funding refreshes a failed check.'
                    )}
              </p>
            </>
          ) : (
            <p className='text-muted-foreground text-sm'>
              {t(
                'Only users in the default account group can participate in activities'
              )}
            </p>
          )}
          <Tabs value={tab} onValueChange={(value) => setTab(String(value))}>
            <TabsList className='h-auto max-w-full flex-wrap'>
              {data.group_allowed && (
                <>
                  <TabsTrigger value='checkin'>{t('Check-in')}</TabsTrigger>
                  <TabsTrigger value='draw'>{t('Lucky draw')}</TabsTrigger>
                  <TabsTrigger value='shop'>{t('Coin shop')}</TabsTrigger>
                </>
              )}
              <TabsTrigger value='records'>{t('Reward history')}</TabsTrigger>
              {(user?.role ?? 0) >= 10 && (
                <TabsTrigger value='admin'>
                  {t('Manage activities')}
                </TabsTrigger>
              )}
            </TabsList>
          </Tabs>
          {tab === 'checkin' && <Checkin data={data} onSuccess={refresh} />}
          {tab === 'draw' && (
            <DrawPanel
              key={data.account.user_id}
              data={data}
              onSuccess={refresh}
            />
          )}
          {tab === 'shop' && (
            <ActivityShop
              key={data.account.user_id}
              data={data}
              onSuccess={refresh}
            />
          )}
          {tab === 'records' && (
            <ActivityRecords key={asset} initialAsset={asset} />
          )}
          {tab === 'admin' && (user?.role ?? 0) >= 10 && (
            <ActivityAdmin data={data} onSuccess={refresh} />
          )}
        </div>
      </SectionPageLayout.Content>
    </SectionPageLayout>
  )
}

function Checkin(props: {
  data: ActivityStatus
  onSuccess: () => Promise<unknown>
}) {
  const { t } = useTranslation()
  const { status } = useStatus()
  const [token, setToken] = useState('')
  const [widget, setWidget] = useState(0)
  const verify = useCallback((value: string) => setToken(value), [])
  const expire = useCallback(() => setToken(''), [])
  const turnstile = !!(status?.turnstile_check && status.turnstile_site_key)
  const rules = props.data.rules
  const checked = props.data.checked_in_today
  const claimed =
    !checked && props.data.checkin_claimed === rules.checkin_cycle
      ? 0
      : Math.min(props.data.checkin_claimed, rules.checkin_cycle)
  const nextDay = checked ? -1 : claimed % rules.checkin_cycle
  const [awarded, setAwarded] = useState<number | null>(null)
  const mutation = useMutation({
    mutationFn: () =>
      activityPost<ActivityAccount>(
        `/checkin?turnstile=${encodeURIComponent(token)}`,
        {}
      ),
    onSuccess: async (account) => {
      setAwarded(account.checkin_reward ?? 0)
      await props.onSuccess()
    },
    onSettled: () => {
      setToken('')
      setWidget((value) => value + 1)
    },
  })
  const totalMin =
    rules.checkin_min * (rules.checkin_cycle - 1) + rules.checkin_bonus_min
  const totalMax =
    rules.checkin_max * (rules.checkin_cycle - 1) + rules.checkin_bonus_max
  return (
    <div className='space-y-5'>
      <Card>
        <CardHeader>
          <CardTitle className='flex items-center gap-2'>
            <CalendarDays className='size-5' aria-hidden />
            {t('Seven-day check-in')}
          </CardTitle>
          <p className='text-muted-foreground text-sm'>
            {t(
              'Complete {{days}} consecutive days to earn {{min}}–{{max}} points. A missed day restarts the streak.',
              {
                days: rules.checkin_cycle,
                min: formatNumber(totalMin),
                max: formatNumber(totalMax),
              }
            )}
          </p>
        </CardHeader>
        <CardContent className='space-y-5'>
          <div className='grid grid-cols-4 gap-2 sm:grid-cols-7'>
            {Array.from({ length: rules.checkin_cycle }, (_, i) => {
              const isClaimed = i < claimed
              const isNext = i === nextDay
              return (
                <div
                  key={i}
                  className={cn(
                    'rounded-lg border px-2 py-3 text-center',
                    isClaimed && 'border-amber-500 bg-amber-500/10',
                    isNext && !isClaimed && 'border-dashed border-amber-500/60'
                  )}
                >
                  <p className='text-muted-foreground text-xs'>
                    {t('Day {{day}}', { day: i + 1 })}
                  </p>
                  <p className='my-2 text-sm font-semibold whitespace-nowrap'>
                    {i === rules.checkin_cycle - 1
                      ? `${rules.checkin_bonus_min}–${rules.checkin_bonus_max}`
                      : `${rules.checkin_min}–${rules.checkin_max}`}
                  </p>
                  <p className='text-xs'>
                    {isClaimed ? t('Claimed') : t('Pending')}
                  </p>
                </div>
              )
            })}
          </div>
          {turnstile && !checked && (
            <Turnstile
              key={widget}
              siteKey={status?.turnstile_site_key ?? ''}
              onVerify={verify}
              onExpire={expire}
            />
          )}
          <Button
            disabled={
              !props.data.config.enabled ||
              props.data.config.checkin_paused ||
              checked ||
              mutation.isPending ||
              (turnstile && !token)
            }
            onClick={() => mutation.mutate()}
          >
            {checked ? t('Checked in today') : t('Claim daily points')}
          </Button>
          {props.data.config.checkin_paused && (
            <p role='status'>{t('Check-in is paused')}</p>
          )}
          {awarded !== null && (
            <p role='status'>
              {t('Received {{count}} points', { count: awarded })}
            </p>
          )}
          <p className='text-muted-foreground text-xs'>
            {t(
              'Check-in resets at midnight Beijing time. Every CNY 1 recharged earns {{count}} points.',
              { count: rules.points_per_cny }
            )}
          </p>
        </CardContent>
      </Card>
      <ActivityRecords source='checkin' compact />
    </div>
  )
}
