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

import { CopyButton } from '@/components/copy-button'
import { Dialog } from '@/components/dialog'
import { ErrorState } from '@/components/error-state'
import { LoadingState } from '@/components/loading-state'
import { toIntlLocale } from '@/i18n/languages'
import { formatQuotaWithCurrency } from '@/lib/currency'
import { formatNumber } from '@/lib/format'
import { getServerErrorMessage } from '@/lib/server-error-message'
import { useAuthStore } from '@/stores/auth-store'

import { activityGet, type Draw, type Entry, type Order } from './api'
import { assetLabels, sourceLabels, prizeLabels, orderLabels } from './labels'

export function ActivityRecordDetail(props: {
  kind: string
  id: number
  admin?: boolean
  onClose: () => void
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const userId = useAuthStore((s) => s.auth.user?.id)
  const query = useQuery({
    queryKey: ['activity', 'detail', userId, props.admin, props.kind, props.id],
    queryFn: () =>
      activityGet<{ entries: Entry[]; draws: Draw[]; orders: Order[] }>(
        `${props.admin ? '/admin' : ''}/records/${props.kind}/${props.id}`
      ),
    staleTime: 30_000,
  })
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose()
      }}
      title={t('Record details')}
      description={t('Linked charges, rewards and redemption records')}
    >
      {query.isPending && <LoadingState />}
      {query.isError && (
        <ErrorState
          description={getServerErrorMessage(query.error)}
          onRetry={() => void query.refetch()}
        />
      )}
      <div className='space-y-3'>
        {query.data?.entries.map((entry) => (
          <div
            key={`entry-${entry.id}`}
            className='space-y-1 rounded-lg border p-3 text-sm'
          >
            <p>
              {t(sourceLabels[entry.source] ?? entry.source)} ·{' '}
              {t(assetLabels[entry.asset] ?? entry.asset)}
            </p>
            <p>
              {t('Change')}: {formatNumber(entry.delta, locale)} ·{' '}
              {t('Balance after')}: {formatNumber(entry.balance, locale)}
            </p>
            <p className='text-muted-foreground'>
              {new Date(entry.created_at * 1000).toLocaleString(locale)}
            </p>
            <p className='break-all'>
              {t('Reference')}: {entry.reference}
            </p>
          </div>
        ))}
        {query.data?.draws.map((draw) => (
          <div
            key={`draw-${draw.id}`}
            className='rounded-lg border p-3 text-sm'
          >
            <p>
              #{draw.id} · {t(prizeLabels[draw.prize] ?? draw.prize)}
            </p>
            <p>
              {draw.quota
                ? formatQuotaWithCurrency(draw.quota)
                : formatNumber(draw.amount, locale)}
            </p>
            {draw.guaranteed && <p>{t('Guaranteed prize')}</p>}
            <p>
              {t('Pool version')}: {draw.pool_version}
            </p>
          </div>
        ))}
        {query.data?.orders.map((order) => (
          <div
            key={`order-${order.id}`}
            className='space-y-2 rounded-lg border p-3 text-sm'
          >
            <p>
              #{order.id} · {order.name} ·{' '}
              {t(orderLabels[order.status] ?? order.status)}
            </p>
            <p>
              {t('Shop coins')}: {formatNumber(order.price, locale)}
            </p>
            <p>
              {t('Expires')}:{' '}
              {new Date(order.expires_at * 1000).toLocaleString(locale)}
            </p>
            <p className='whitespace-pre-wrap'>{order.contact}</p>
            {order.code && (
              <CopyButton value={order.code}>
                {t('Copy redemption code')}
              </CopyButton>
            )}
            {order.closed_at > 0 && (
              <p>
                {t('Closed at')}:{' '}
                {new Date(order.closed_at * 1000).toLocaleString(locale)}
              </p>
            )}
          </div>
        ))}
      </div>
    </Dialog>
  )
}
