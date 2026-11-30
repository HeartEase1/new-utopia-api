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
import { CalendarDays, Coins, Gift, Sparkles, Ticket } from 'lucide-react'
import { useCallback, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ErrorState } from '@/components/error-state'
import { SectionPageLayout } from '@/components/layout'
import { LoadingState } from '@/components/loading-state'
import { Turnstile } from '@/components/turnstile'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useStatus } from '@/hooks/use-status'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'
import { useAuthStore } from '@/stores/auth-store'

import { ActivityAdmin } from './admin'
import {
  activityGet,
  activityPost,
  activityRequestKey,
  type ActivityStatus,
  type ActivityAccount,
  type Draw,
} from './api'
import { prizeLabels } from './labels'
import { ActivityRecords } from './records'
import { ActivityShop } from './shop'

export function ActivityCenter() {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const user = useAuthStore((s) => s.auth.user)
  const queryClient = useQueryClient()
  const [tab, setTab] = useState('checkin')
  const [asset, setAsset] = useState('points')
  const query = useQuery({
    queryKey: ['activity', 'status', user?.id],
    queryFn: () => activityGet<ActivityStatus>(''),
    staleTime: 30_000,
  })
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: ['activity'] })
  if (query.isPending) return <LoadingState />
  if (query.isError) return <ErrorState onRetry={() => void query.refetch()} />
  const data = query.data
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
                className='h-auto justify-start rounded-xl p-4 sm:p-6'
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
                  <span className='block text-2xl font-semibold tabular-nums'>
                    {formatNumber(item.value, locale)}
                  </span>
                </span>
              </Button>
            ))}
          </div>
          {!data.config.enabled && (
            <p role='status' className='text-muted-foreground'>
              {t('Activity is paused')}
            </p>
          )}
          <Tabs value={tab} onValueChange={(value) => setTab(String(value))}>
            <TabsList className='h-auto max-w-full flex-wrap'>
              <TabsTrigger value='checkin'>{t('Check-in')}</TabsTrigger>
              <TabsTrigger value='draw'>{t('Lucky draw')}</TabsTrigger>
              <TabsTrigger value='shop'>{t('Coin shop')}</TabsTrigger>
              <TabsTrigger value='records'>{t('Reward history')}</TabsTrigger>
              {(user?.role ?? 0) >= 10 && (
                <TabsTrigger value='admin'>
                  {t('Manage activities')}
                </TabsTrigger>
              )}
            </TabsList>
          </Tabs>
          {tab === 'checkin' && <Checkin data={data} onSuccess={refresh} />}
          {tab === 'draw' && <DrawPanel data={data} onSuccess={refresh} />}
          {tab === 'shop' && <ActivityShop data={data} onSuccess={refresh} />}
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
  const checked = props.data.checked_in_today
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
  const yesterday = new Date(`${props.data.date}T00:00:00+08:00`)
  yesterday.setTime(yesterday.getTime() - 86_400_000)
  const last = new Date(`${props.data.account.last_checkin}T00:00:00+08:00`)
  const continuous = checked || last.getTime() === yesterday.getTime()
  const streak =
    continuous && (checked || props.data.account.streak < 7)
      ? props.data.account.streak
      : 0
  return (
    <div className='space-y-5'>
      <Card>
        <CardHeader>
          <CardTitle className='flex items-center gap-2'>
            <CalendarDays className='size-5' />
            {t('Seven-day check-in')}
          </CardTitle>
          <p className='text-muted-foreground text-sm'>
            {t(
              'Complete 7 consecutive days to earn 400–1000 points. A missed day restarts the streak.'
            )}
          </p>
        </CardHeader>
        <CardContent className='space-y-5'>
          <div className='grid grid-cols-4 gap-2 sm:grid-cols-7'>
            {Array.from({ length: 7 }, (_, i) => (
              <div
                key={i}
                className={`rounded-lg border px-2 py-3 text-center ${i < streak ? 'border-amber-500 bg-amber-500/10' : 'bg-muted/30'}`}
              >
                <p className='text-muted-foreground text-xs'>
                  {t('Day {{day}}', { day: i + 1 })}
                </p>
                <p className='my-2 text-sm font-semibold whitespace-nowrap'>
                  {i === 6 ? '160–400' : '40–100'}
                </p>
                <p className='text-xs'>
                  {i < streak ? t('Claimed') : t('Points')}
                </p>
              </div>
            ))}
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
              checked ||
              mutation.isPending ||
              (turnstile && !token)
            }
            onClick={() => mutation.mutate()}
          >
            {checked ? t('Checked in today') : t('Claim daily points')}
          </Button>
          {awarded !== null && (
            <p role='status'>
              {t('Received {{count}} points', { count: awarded })}
            </p>
          )}
          <p className='text-muted-foreground text-xs'>
            {t(
              'Check-in resets at midnight Beijing time. Recharge CNY 1 to earn 10 points.'
            )}
          </p>
        </CardContent>
      </Card>
      <ActivityRecords source='checkin' compact />
    </div>
  )
}

function DrawPanel(props: {
  data: ActivityStatus
  onSuccess: () => Promise<unknown>
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const [result, setResult] = useState<Draw | null>(null)
  const mutation = useMutation({
    mutationFn: async () => {
      const request = activityRequestKey(props.data.account.user_id, 'draw')
      const draw = await activityPost<Draw>('/draw', {
        request_key: request.key,
      })
      request.complete()
      return draw
    },
    onSuccess: async (draw) => {
      setResult(draw)
      await props.onSuccess()
    },
  })
  return (
    <div className='space-y-5'>
      <Card className='overflow-hidden'>
        <CardHeader>
          <CardTitle className='flex items-center gap-2'>
            <Ticket className='size-5' />
            {t('Lucky draw')}
          </CardTitle>
          <p className='text-muted-foreground text-sm'>
            {t(
              'Recharge CNY 10 in the last 7 days to unlock draws and redemptions for today.'
            )}
          </p>
        </CardHeader>
        <CardContent className='space-y-5'>
          <div className='grid grid-cols-2 gap-3 sm:grid-cols-5'>
            {props.data.prizes.map((prize) => (
              <div
                key={prize.key}
                className='bg-muted/30 rounded-xl border p-3'
              >
                <Gift className='mb-2 size-5 text-amber-500' />
                <p className='text-sm font-medium'>
                  {t(prizeLabels[prize.key])}
                </p>
                <p className='text-muted-foreground mt-1 text-xs'>
                  {formatNumber(prize.weight / 100, locale)}%
                  {prize.asset === 'coins' && ` · ${prize.min}–${prize.max}`}
                </p>
              </div>
            ))}
          </div>
          <div className='flex flex-wrap items-center gap-4'>
            <Button
              disabled={
                mutation.isPending ||
                !props.data.config.enabled ||
                !props.data.config.draw_enabled ||
                props.data.account.draw_count >= 5 ||
                props.data.account.points < 100
              }
              onClick={() => mutation.mutate()}
            >
              {mutation.isPending ? t('Drawing…') : t('Draw · 100 points')}
            </Button>
            <p className='text-sm'>
              {t('{{count}} draws remaining today', {
                count: Math.max(0, 5 - props.data.account.draw_count),
              })}
            </p>
          </div>
          <p className='text-sm'>
            {t('Guaranteed at least 1 balance within {{count}} draws', {
              count: 50 - props.data.account.pity,
            })}
          </p>
          <p className='text-muted-foreground text-xs'>
            {t(
              'A 1 or 10 balance prize resets the guarantee. On the guaranteed draw, 10 balance has a {{chance}}% chance and all other results award 1 balance. Coin bags open automatically with equal chances for each amount.',
              {
                chance: formatNumber(
                  (props.data.prizes.find((prize) => prize.key === 'balance10')
                    ?.weight ?? 0) / 100,
                  locale
                ),
              }
            )}
          </p>
          {result && (
            <div
              role='status'
              className='rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 font-medium'
            >
              {t(prizeLabels[result.prize])}
              {result.prize.startsWith('coins_') &&
                ` · ${t('{{count}} shop coins', { count: result.amount })}`}
            </div>
          )}
        </CardContent>
      </Card>
      <ActivityRecords kind='draws' compact />
    </div>
  )
}
