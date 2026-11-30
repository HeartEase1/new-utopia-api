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
      await activityPost('/redeem', {
        request_key: request.key,
        product_id: product.id,
        expected_price: product.price,
      })
      request.complete()
    },
    onSuccess: async () => {
      setSelected(null)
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
        {query.data?.map((product) => (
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
              <Button
                className='w-full'
                disabled={
                  !props.data.config.enabled ||
                  !props.data.config.shop_enabled ||
                  product.stock < 1 ||
                  props.data.account.coins < product.price
                }
                onClick={() => setSelected(product)}
              >
                {t('Redeem product')}
              </Button>
            </CardContent>
          </Card>
        ))}
      </div>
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
    </div>
  )
}
