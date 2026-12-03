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
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { CopyButton } from '@/components/copy-button'
import {
  StaticDataTable,
  type StaticDataTableColumn,
} from '@/components/data-table'
import { ErrorState } from '@/components/error-state'
import { LoadingState } from '@/components/loading-state'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { useDebounce } from '@/hooks/use-debounce'
import { toIntlLocale } from '@/i18n/languages'
import { formatQuotaWithCurrency } from '@/lib/currency'
import { formatNumber } from '@/lib/format'
import { getServerErrorMessage } from '@/lib/server-error-message'
import { cn } from '@/lib/utils'
import { useAuthStore } from '@/stores/auth-store'

import {
  activityGet,
  type Draw,
  type Entry,
  type Order,
  type Usage,
} from './api'
import { assetLabels, orderLabels, prizeLabels, sourceLabels } from './labels'
import { ActivityRecordDetail } from './record-detail'

type RewardRow = Partial<Entry & Draw & Order & Usage> & {
  id: number
  user_id: number
}

export function ActivityRecords(props: {
  initialAsset?: string
  source?: string
  kind?: string
  compact?: boolean
  admin?: boolean
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const userId = useAuthStore((s) => s.auth.user?.id)
  const [detailId, setDetailId] = useState<number | null>(null)
  const [page, setPage] = useState(1)
  const [asset, setAsset] = useState(props.initialAsset ?? '')
  const [kind, setKind] = useState(props.kind ?? 'entries')
  const [direction, setDirection] = useState('')
  const [source, setSource] = useState(props.source ?? '')
  const [user, setUser] = useState('')
  const [reference, setReference] = useState('')
  const [start, setStart] = useState('')
  const [end, setEnd] = useState('')
  const debouncedUser = useDebounce(user)
  const debouncedReference = useDebounce(reference)
  const params: Record<string, string | number> = {
    page,
    asset,
    source,
    direction,
    user_id: debouncedUser,
    reference: debouncedReference,
  }
  if (start) {
    params.start = Math.floor(
      new Date(`${start}T00:00:00+08:00`).getTime() / 1000
    )
  }
  if (end) {
    params.end =
      Math.floor(new Date(`${end}T00:00:00+08:00`).getTime() / 1000) + 86400
  }
  const query = useQuery({
    queryKey: ['activity', 'records', userId, props.admin, kind, params],
    queryFn: () =>
      activityGet<RewardRow[]>(
        `${props.admin ? '/admin' : ''}/records/${kind}`,
        params
      ),
    staleTime: 30_000,
  })
  const time = (stamp?: number) =>
    stamp ? new Date(stamp * 1000).toLocaleString(locale) : '—'
  const columns: StaticDataTableColumn<RewardRow>[] = [
    {
      id: 'date',
      header: t('Time'),
      cell: (row) => row.date ?? time(row.created_at),
    },
  ]
  if (props.admin) {
    columns.push({
      id: 'user',
      header: t('User ID'),
      cell: (row) => row.user_id,
    })
  }
  if (kind === 'entries') {
    columns.push(
      {
        id: 'source',
        header: t('Source'),
        cell: (row) => (
          <div>
            {t(sourceLabels[row.source ?? ''] ?? row.source ?? '')}
            <p className='text-muted-foreground text-xs'>
              {t(assetLabels[row.asset ?? ''] ?? '')}
            </p>
          </div>
        ),
      },
      {
        id: 'delta',
        header: t('Change'),
        cell: (row) => (
          <span className='font-medium tabular-nums'>
            {(row.delta ?? 0) > 0 ? '+' : ''}
            {formatNumber(row.delta ?? 0, locale)}
          </span>
        ),
      },
      {
        id: 'balance',
        header: t('Balance after'),
        cell: (row) => formatNumber(row.balance ?? 0, locale),
      },
      {
        id: 'reference',
        header: t('Reference'),
        cell: (row) => (
          <span className='text-xs break-all'>{row.reference}</span>
        ),
      }
    )
  }
  if (kind === 'draws') {
    columns.push(
      {
        id: 'prize',
        header: t('Prize'),
        cell: (row) => (
          <div>
            {t(prizeLabels[row.prize ?? ''] ?? '')}
            {row.prize?.startsWith('coins_') && (
              <p>{t('{{count}} shop coins', { count: row.amount })}</p>
            )}
            {row.guaranteed && (
              <p className='text-muted-foreground text-xs'>
                {t('Guaranteed prize')}
              </p>
            )}
          </div>
        ),
      },
      {
        id: 'quota',
        header: t('API balance'),
        cell: (row) => (row.quota ? formatQuotaWithCurrency(row.quota) : '—'),
      }
    )
    if (props.admin) {
      columns.push({
        id: 'version',
        header: t('Pool version'),
        cell: (row) => row.pool_version,
      })
    }
  }
  if (kind === 'orders') {
    columns.push({
      id: 'orderId',
      header: t('Order ID'),
      cell: (row) => `#${row.id}`,
    })
    if (props.admin) {
      columns.push({
        id: 'closed',
        header: t('Closed at'),
        cell: (row) => (
          <div>
            {time(row.closed_at)}
            <p>
              {t('User ID')} {row.operator_id ?? '—'}
            </p>
          </div>
        ),
      })
    }
    columns.push(
      {
        id: 'product',
        header: t('Product'),
        cell: (row) => (
          <div>
            <p className='font-medium'>{row.name}</p>
            <p className='max-w-sm text-xs whitespace-pre-wrap'>
              {row.contact}
            </p>
            <p className='text-muted-foreground text-xs'>
              {t('Expires')} {time(row.expires_at)}
            </p>
          </div>
        ),
      },
      {
        id: 'price',
        header: t('Shop coins'),
        cell: (row) => formatNumber(row.price ?? 0, locale),
      },
      {
        id: 'status',
        header: t('Status'),
        cell: (row) => t(orderLabels[row.status ?? ''] ?? ''),
      },
      {
        id: 'code',
        header: t('Redemption code'),
        cell: (row) =>
          row.code ? (
            <div className='max-w-56'>
              <code className='text-xs break-all'>{row.code}</code>
              <CopyButton size='sm' value={row.code}>
                {t('Copy redemption code')}
              </CopyButton>
            </div>
          ) : (
            `#${row.id}`
          ),
      }
    )
  }
  if (kind === 'usage') {
    columns.push(
      {
        id: 'quota',
        header: t('Daily consumption'),
        cell: (row) => formatQuotaWithCurrency(row.quota ?? 0),
      },
      {
        id: 'coins',
        header: t('Shop coins'),
        cell: (row) => formatNumber(row.coins ?? 0, locale),
      }
    )
  }
  if (kind !== 'usage') {
    columns.push({
      id: 'details',
      header: t('Details'),
      cell: (row) => (
        <Button variant='ghost' size='sm' onClick={() => setDetailId(row.id)}>
          {t('Details')}
        </Button>
      ),
    })
  }
  return (
    <div className='space-y-3'>
      {detailId !== null && (
        <ActivityRecordDetail
          kind={kind}
          id={detailId}
          admin={props.admin}
          onClose={() => setDetailId(null)}
        />
      )}
      {!props.compact && (
        <div className='flex flex-wrap gap-2'>
          <RewardFilter
            label={t('Record type')}
            value={kind}
            onChange={(value) => {
              setKind(value)
              setPage(1)
            }}
            options={{
              entries: t('Reward history'),
              draws: t('Draw history'),
              orders: t('My redemptions'),
              usage: t('Daily consumption'),
            }}
          />
          {kind === 'entries' && (
            <>
              <RewardFilter
                label={t('Asset')}
                value={asset}
                onChange={(value) => {
                  setAsset(value)
                  setPage(1)
                }}
                options={{
                  '': t('All assets'),
                  points: t('Points'),
                  coins: t('Shop coins'),
                }}
              />
              <RewardFilter
                label={t('Direction')}
                value={direction}
                onChange={(value) => {
                  setDirection(value)
                  setPage(1)
                }}
                options={{ '': t('All'), in: t('Income'), out: t('Expense') }}
              />
              <RewardFilter
                label={t('Source')}
                value={source}
                onChange={(value) => {
                  setSource(value)
                  setPage(1)
                }}
                options={Object.fromEntries([
                  ['', t('All sources')],
                  ...Object.entries(sourceLabels).map(([key, label]) => [
                    key,
                    t(label),
                  ]),
                ])}
              />
              <Input
                aria-label={t('Reference')}
                placeholder={t('Reference')}
                className='w-40'
                value={reference}
                onChange={(e) => {
                  setReference(e.target.value)
                  setPage(1)
                }}
              />
              <Input
                type='date'
                aria-label={t('Start date')}
                className='w-40'
                value={start}
                onChange={(e) => {
                  setStart(e.target.value)
                  setPage(1)
                }}
              />
              <Input
                type='date'
                aria-label={t('End date')}
                className='w-40'
                value={end}
                onChange={(e) => {
                  setEnd(e.target.value)
                  setPage(1)
                }}
              />
            </>
          )}
          {props.admin && (
            <Input
              type='number'
              aria-label={t('User ID')}
              placeholder={t('User ID')}
              className='w-32'
              value={user}
              onChange={(e) => {
                setUser(e.target.value)
                setPage(1)
              }}
            />
          )}
        </div>
      )}
      <div className='flex items-center justify-between gap-2'>
        <span className='text-muted-foreground text-xs'>
          {t('Page {{page}}', { page })}
        </span>
        <div className='flex gap-2'>
          <Button
            variant='outline'
            size='sm'
            disabled={page === 1 || query.isFetching}
            onClick={() => setPage(page - 1)}
          >
            {t('Previous')}
          </Button>
          <Button
            variant='outline'
            size='sm'
            disabled={
              !query.data || query.data.length <= 30 || query.isFetching
            }
            onClick={() => setPage(page + 1)}
          >
            {t('Next')}
          </Button>
        </div>
      </div>
      {query.isPending && <LoadingState />}
      {query.isError && (
        <ErrorState
          description={getServerErrorMessage(query.error)}
          onRetry={() => void query.refetch()}
        />
      )}
      {query.data && (
        // The list scrolls inside its own frame: a long history never stretches
        // the page, and the page keeps scrolling once the list reaches its end.
        <div
          className={cn(
            'overscroll-contain overflow-auto rounded-md border',
            props.compact ? 'max-h-72' : 'max-h-[22rem]'
          )}
        >
          <StaticDataTable
            className='overflow-visible rounded-none border-0'
            tableClassName='[&_thead_th]:bg-background [&_thead_th]:sticky [&_thead_th]:top-0 [&_thead_th]:z-10'
            data={query.data.slice(0, 30)}
            columns={columns}
            getRowKey={(row) => row.id}
            emptyContent={t('No reward records yet')}
          />
        </div>
      )}
    </div>
  )
}

export function RewardFilter(props: {
  label: string
  value: string
  onChange: (value: string) => void
  options: Record<string, string>
}) {
  return (
    <Select
      value={props.value}
      onValueChange={(value) => props.onChange(value ?? '')}
    >
      <SelectTrigger aria-label={props.label} className='min-w-32'>
        <SelectValue>{props.options[props.value]}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        {Object.entries(props.options).map(([value, label]) => (
          <SelectItem key={value} value={value}>
            {label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
