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
import { useMutation, useQuery } from '@tanstack/react-query'
import { Gift } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ConfirmDialog } from '@/components/confirm-dialog'
import { CopyButton } from '@/components/copy-button'
import { Dialog } from '@/components/dialog'
import { ErrorState } from '@/components/error-state'
import { LoadingState } from '@/components/loading-state'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'

import {
  activityGet,
  activityPost,
  activityRequestKey,
  type ActivityStatus,
  type Order,
  type Product,
} from './api'
import { ActivityRecords } from './records'

export function ActivityShop(props: {
  data: ActivityStatus
  onSuccess: () => Promise<unknown>
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const [selected, setSelected] = useState<Product | null>(null)
  const [order, setOrder] = useState<Order | null>(null)
  const eligibilityCheckedToday =
    props.data.account.eligibility_date === props.data.date
  const query = useQuery({
    queryKey: ['activity', 'products'],
    queryFn: () => activityGet<Product[]>('/products'),
    staleTime: 30_000,
  })
  const mutation = useMutation({
    mutationFn: async (product: Product) => {
      const request = activityRequestKey(
        props.data.account.user_id,
        `redeem-${product.id}`
      )
      const redeemed = await activityPost<Order>('/redeem', {
        request_key: request.key,
        product_id: product.id,
        expected_price: product.price,
      })
      request.complete()
      return redeemed
    },
    onSuccess: async (redeemed) => {
      setSelected(null)
      setOrder(redeemed)
      await props.onSuccess()
    },
  })
  return (
    <div className='space-y-6'>
      <p className='text-muted-foreground text-sm'>
        {t(
          'Shop coins are awarded after midnight for yesterday’s API consumption. Daily fractions are discarded.'
        )}
      </p>
      {query.isPending && <LoadingState />}
      {query.isError && <ErrorState onRetry={() => void query.refetch()} />}
      {query.data?.length === 0 && (
        <p className='text-muted-foreground py-8 text-center'>
          {t('No products available yet')}
        </p>
      )}
      <div className='grid gap-4 sm:grid-cols-2 xl:grid-cols-3'>
        {query.data?.map((product) => {
          const soldOut = product.stock < 1
          const shortfall = product.price - props.data.account.coins
          return (
            <Card key={product.id} className='overflow-hidden'>
              {product.image ? (
                <img
                  src={product.image}
                  alt={product.name}
                  loading='lazy'
                  referrerPolicy='no-referrer'
                  className='aspect-[4/3] w-full bg-white object-contain'
                />
              ) : (
                <div className='bg-muted flex aspect-[4/3] items-center justify-center'>
                  <Gift className='size-12 text-amber-500' />
                </div>
              )}
              <CardContent className='space-y-3 p-5'>
                <h3 className='font-semibold'>{product.name}</h3>
                <p className='text-muted-foreground text-sm whitespace-pre-wrap'>
                  {product.description}
                </p>
                <p className='text-lg font-semibold'>
                  {formatNumber(product.price, locale)} {t('Shop coins')}
                </p>
                <p className='text-muted-foreground text-xs'>
                  {t('Stock {{stock}} · Limit {{limit}} per person', {
                    stock: product.stock,
                    limit: product.limit_per_user,
                  })}
                </p>
                {soldOut && (
                  <p className='text-muted-foreground text-sm'>
                    {t('Sold out')}
                  </p>
                )}
                {!soldOut && shortfall > 0 && (
                  <p className='text-muted-foreground text-sm'>
                    {t('You need {{count}} more shop coins', {
                      count: shortfall,
                    })}
                  </p>
                )}
                <Button
                  className='w-full'
                  disabled={
                    !props.data.config.enabled ||
                    !props.data.config.shop_enabled ||
                    (eligibilityCheckedToday && !props.data.account.eligible) ||
                    product.stock < 1 ||
                    props.data.account.coins < product.price
                  }
                  onClick={() => setSelected(product)}
                >
                  {t('Redeem product')}
                </Button>
              </CardContent>
            </Card>
          )
        })}
      </div>
      {!props.data.config.enabled || !props.data.config.shop_enabled ? (
        <p className='text-muted-foreground text-sm'>
          {t('Redemptions are paused')}
        </p>
      ) : null}
      {props.data.config.enabled &&
      props.data.config.shop_enabled &&
      eligibilityCheckedToday &&
      !props.data.account.eligible ? (
        <p className='text-muted-foreground text-sm'>
          {t(
            'Recharge CNY {{amount}} in the last 7 days to unlock draws and redemptions',
            {
              amount: formatNumber(
                props.data.rules.eligibility_cents / 100,
                locale
              ),
            }
          )}
        </p>
      ) : null}
      <h2 className='font-semibold'>{t('My redemptions')}</h2>
      <ActivityRecords kind='orders' compact />
      <ConfirmDialog
        open={selected !== null}
        onOpenChange={(open) => {
          if (!open && !mutation.isPending) setSelected(null)
        }}
        title={t('Confirm redemption')}
        desc={
          <div className='space-y-2'>
            <p>{selected?.name}</p>
            <p>{t('Spend {{count}} shop coins', { count: selected?.price })}</p>
            <p>
              {t(
                'Redeem within {{days}} days. Contact the administrator with your code.',
                { days: selected?.valid_days }
              )}
            </p>
            <p className='whitespace-pre-wrap'>
              {selected?.contact || props.data.config.contact}
            </p>
          </div>
        }
        confirmText={t('Redeem product')}
        isLoading={mutation.isPending}
        handleConfirm={() => {
          if (selected) mutation.mutate(selected)
        }}
      />
      <Dialog
        open={order !== null}
        onOpenChange={(open) => {
          if (!open) setOrder(null)
        }}
        title={t('Redemption confirmed')}
        description={t(
          'Keep this code and contact the administrator to receive your reward.'
        )}
        footer={<Button onClick={() => setOrder(null)}>{t('Done')}</Button>}
      >
        {order && (
          <div className='space-y-4'>
            <p className='font-medium'>{order.name}</p>
            <div className='bg-muted/40 flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3'>
              <code className='text-sm break-all'>{order.code}</code>
              <CopyButton size='sm' value={order.code ?? ''}>
                {t('Copy redemption code')}
              </CopyButton>
            </div>
            <p className='text-muted-foreground text-sm'>
              {t('Expires')}{' '}
              {new Date(order.expires_at * 1000).toLocaleString(locale)}
            </p>
            <p className='text-muted-foreground text-sm whitespace-pre-wrap'>
              {order.contact || props.data.config.contact}
            </p>
          </div>
        )}
      </Dialog>
    </div>
  )
}
