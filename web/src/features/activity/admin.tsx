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
import { useMutation, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'

import { ConfirmDialog } from '@/components/confirm-dialog'
import { StaticDataTable } from '@/components/data-table'
import { Dialog } from '@/components/dialog'
import { ErrorState } from '@/components/error-state'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { toIntlLocale } from '@/i18n/languages'
import { formatQuotaWithCurrency } from '@/lib/currency'
import { formatNumber } from '@/lib/format'
import { useAuthStore } from '@/stores/auth-store'

import {
  activityGet,
  activityPost,
  type ActivityConfig,
  type ActivityStatus,
  type Order,
  type Product,
} from './api'
import { orderLabels, prizeLabels } from './labels'
import { ActivityRecords } from './records'

const productSchema = z.object({
  id: z.number(),
  version: z.number(),
  name: z.string().min(1).max(200),
  image: z.string().max(2048),
  description: z.string().max(10000),
  contact: z.string().max(2000),
  price: z.number().int().positive(),
  stock: z.number().int().min(0).max(1000000),
  limit_per_user: z.number().int().min(1).max(1000000),
  valid_days: z.number().int().min(1).max(3650),
  active: z.boolean(),
})
const blankProduct: Product = {
  id: 0,
  version: 0,
  name: '',
  image: '',
  description: '',
  contact: '',
  price: 100,
  stock: 1,
  limit_per_user: 1,
  valid_days: 30,
  active: false,
}

export function ActivityAdmin(props: {
  data: ActivityStatus
  onSuccess: () => Promise<unknown>
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const user = useAuthStore((s) => s.auth.user)
  const role = user?.role ?? 0
  const summary = useQuery({
    queryKey: ['activity', 'admin', 'summary', user?.id],
    queryFn: () =>
      activityGet<
        { prize: string; count: number; amount: number; quota: number }[]
      >('/admin/summary'),
    staleTime: 60_000,
  })
  const [editing, setEditing] = useState<Product | null>(null)
  const query = useQuery({
    queryKey: ['activity', 'admin', 'products', user?.id],
    queryFn: () => activityGet<Product[]>('/admin/products'),
  })
  return (
    <div className='space-y-6'>
      <Card>
        <CardHeader>
          <CardTitle>{t('Prize totals in the last 30 days')}</CardTitle>
        </CardHeader>
        <CardContent>
          {summary.isError && (
            <ErrorState onRetry={() => void summary.refetch()} />
          )}
          <StaticDataTable
            data={summary.data ?? []}
            getRowKey={(row) => row.prize}
            columns={[
              {
                id: 'prize',
                header: t('Prize'),
                cell: (row) => t(prizeLabels[row.prize]),
              },
              {
                id: 'count',
                header: t('Count'),
                cell: (row) => formatNumber(row.count, locale),
              },
              {
                id: 'amount',
                header: t('Amount'),
                cell: (row) =>
                  row.quota
                    ? formatQuotaWithCurrency(row.quota)
                    : formatNumber(row.amount, locale),
              },
            ]}
          />
        </CardContent>
      </Card>
      {role >= 100 && (
        <Settings
          key={props.data.config.version}
          config={props.data.config}
          onSuccess={props.onSuccess}
        />
      )}
      <Card>
        <CardHeader className='flex-row items-center justify-between'>
          <CardTitle>{t('Manage products')}</CardTitle>
          <Button onClick={() => setEditing({ ...blankProduct })}>
            {t('Add product')}
          </Button>
        </CardHeader>
        <CardContent>
          {query.isError && <ErrorState onRetry={() => void query.refetch()} />}
          <StaticDataTable
            data={query.data ?? []}
            getRowKey={(row) => row.id}
            columns={[
              { id: 'name', header: t('Product'), cell: (row) => row.name },
              {
                id: 'price',
                header: t('Shop coins'),
                cell: (row) => formatNumber(row.price, locale),
              },
              { id: 'stock', header: t('Stock'), cell: (row) => row.stock },
              {
                id: 'status',
                header: t('Status'),
                cell: (row) => (row.active ? t('Active') : t('Inactive')),
              },
              {
                id: 'edit',
                header: t('Actions'),
                cell: (row) => (
                  <Button
                    size='sm'
                    variant='outline'
                    onClick={() => setEditing(row)}
                  >
                    {t('Edit')}
                  </Button>
                ),
              },
            ]}
          />
        </CardContent>
      </Card>
      <RedemptionAdmin onSuccess={props.onSuccess} />
      <h2 className='font-semibold'>{t('Activity reconciliation')}</h2>
      <ActivityRecords admin />
      {role >= 100 && <RefundAdmin onSuccess={props.onSuccess} />}
      {editing && (
        <ProductEditor
          product={editing}
          onClose={() => setEditing(null)}
          onSuccess={props.onSuccess}
        />
      )}
    </div>
  )
}

function Settings(props: {
  config: ActivityConfig
  onSuccess: () => Promise<unknown>
}) {
  const { t } = useTranslation()
  const [config, setConfig] = useState(props.config)
  const [weights, setWeights] = useState<number[]>(
    () => JSON.parse(props.config.weights) as number[]
  )
  const mutation = useMutation({
    mutationFn: () =>
      activityPost(
        '/admin/config',
        { ...config, weights: JSON.stringify(weights) },
        'put'
      ),
    onSuccess: props.onSuccess,
  })
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('Activity settings')}</CardTitle>
      </CardHeader>
      <CardContent className='space-y-4'>
        <div className='flex flex-wrap gap-6'>
          {(
            [
              { key: 'enabled', label: 'Enable activities' },
              { key: 'draw_enabled', label: 'Enable lucky draw' },
              { key: 'shop_enabled', label: 'Enable redemptions' },
            ] as const
          ).map((item) => (
            <Label key={item.key} className='flex items-center gap-2'>
              <Switch
                checked={config[item.key]}
                onCheckedChange={(checked) =>
                  setConfig({ ...config, [item.key]: checked })
                }
              />
              {t(item.label)}
            </Label>
          ))}
        </div>
        <Label htmlFor='activity-contact'>{t('Contact administrator')}</Label>
        <Textarea
          id='activity-contact'
          value={config.contact}
          onChange={(e) => setConfig({ ...config, contact: e.target.value })}
          maxLength={2000}
        />
        <Label htmlFor='activity-exchange'>{t('CNY exchange rates')}</Label>
        <Textarea
          id='activity-exchange'
          value={config.exchange_rates}
          onChange={(e) =>
            setConfig({ ...config, exchange_rates: e.target.value })
          }
          placeholder='{"EUR":7.8,"JPY":0.05}'
          maxLength={4096}
        />
        <p className='text-muted-foreground text-xs'>
          {t(
            'Optional rates: CNY per currency unit. CNY and USD use site settings. Unconfigured currencies do not earn recharge points or eligibility.'
          )}
        </p>
        <p className='text-muted-foreground text-sm'>
          {t(
            'Probabilities use basis points. 1 means 0.01%; total must be 10000.'
          )}
        </p>
        <div className='grid grid-cols-2 gap-3 sm:grid-cols-5'>
          {Object.entries(prizeLabels).map(([key, label], index) => (
            <div key={key} className='space-y-1'>
              <Label htmlFor={`weight-${key}`}>{t(label)}</Label>
              <Input
                id={`weight-${key}`}
                type='number'
                min={0}
                max={10000}
                step={1}
                value={weights[index]}
                onChange={(e) =>
                  setWeights(
                    weights.map((value, i) =>
                      i === index ? Number(e.target.value) : value
                    )
                  )
                }
              />
            </div>
          ))}
        </div>
        <p className='text-muted-foreground text-xs'>
          {t(
            'Reward balance conversion is frozen when activities are first enabled.'
          )}
          {config.quota_per_balance > 0 &&
            ` ${formatQuotaWithCurrency(config.quota_per_balance)}`}
        </p>
        <Button
          disabled={
            mutation.isPending ||
            weights.reduce((sum, value) => sum + value, 0) !== 10000
          }
          onClick={() => mutation.mutate()}
        >
          {t('Save settings')}
        </Button>
      </CardContent>
    </Card>
  )
}

function ProductEditor(props: {
  product: Product
  onClose: () => void
  onSuccess: () => Promise<unknown>
}) {
  const { t } = useTranslation()
  const form = useForm<Product>({
    resolver: zodResolver(productSchema),
    defaultValues: props.product,
  })
  const mutation = useMutation({
    mutationFn: (product: Product) => activityPost('/admin/products', product),
    onSuccess: async () => {
      await props.onSuccess()
      props.onClose()
    },
  })
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !mutation.isPending) props.onClose()
      }}
      title={t('Product settings')}
    >
      <form
        className='space-y-4'
        onSubmit={form.handleSubmit((values) => mutation.mutate(values))}
      >
        {(
          [
            { key: 'name', label: 'Product name' },
            { key: 'image', label: 'Image URL' },
            { key: 'contact', label: 'Contact administrator' },
          ] as const
        ).map((field) => (
          <div key={field.key} className='space-y-1'>
            <Label htmlFor={`product-${field.key}`}>{t(field.label)}</Label>
            <Input
              id={`product-${field.key}`}
              {...form.register(field.key)}
              aria-invalid={!!form.formState.errors[field.key]}
            />
          </div>
        ))}
        <Label htmlFor='product-description'>{t('Description')}</Label>
        <Textarea id='product-description' {...form.register('description')} />
        <div className='grid grid-cols-2 gap-3'>
          {(
            [
              { key: 'price', label: 'Coin price' },
              { key: 'stock', label: 'Stock' },
              { key: 'limit_per_user', label: 'Limit per person' },
              { key: 'valid_days', label: 'Redemption validity (days)' },
            ] as const
          ).map((field) => (
            <div key={field.key} className='space-y-1'>
              <Label htmlFor={`product-${field.key}`}>{t(field.label)}</Label>
              <Input
                id={`product-${field.key}`}
                type='number'
                {...form.register(field.key, { valueAsNumber: true })}
                aria-invalid={!!form.formState.errors[field.key]}
              />
            </div>
          ))}
        </div>
        <Label className='flex items-center gap-2'>
          <Switch
            checked={form.watch('active')}
            onCheckedChange={(checked) => form.setValue('active', checked)}
          />
          {t('Active')}
        </Label>
        {Object.keys(form.formState.errors).length > 0 && (
          <p role='alert' className='text-destructive text-sm'>
            {t('Invalid product settings')}
          </p>
        )}
        <Button type='submit' disabled={mutation.isPending}>
          {t('Save product')}
        </Button>
      </form>
    </Dialog>
  )
}

function RedemptionAdmin(props: { onSuccess: () => Promise<unknown> }) {
  const { t } = useTranslation()
  const [code, setCode] = useState('')
  const [order, setOrder] = useState<Order | null>(null)
  const [action, setAction] = useState('')
  const find = useMutation({
    mutationFn: () =>
      activityPost<Order>('/admin/orders/find', { code: code.trim() }),
    onSuccess: (value) => {
      setOrder(value)
      setCode('')
    },
  })
  const close = useMutation({
    mutationFn: () =>
      activityPost('/admin/orders/close', { id: order?.id, action }),
    onSuccess: async () => {
      setOrder(null)
      setAction('')
      await props.onSuccess()
    },
  })
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('Verify redemption code')}</CardTitle>
      </CardHeader>
      <CardContent className='space-y-3'>
        <div className='flex gap-2'>
          <Input
            aria-label={t('Redemption code')}
            value={code}
            onChange={(e) => {
              setCode(e.target.value)
              setOrder(null)
            }}
            autoComplete='off'
          />
          <Button
            disabled={find.isPending || !code.trim()}
            onClick={() => find.mutate()}
          >
            {t('Find order')}
          </Button>
        </div>
        {order && (
          <div className='space-y-2'>
            <p>
              {order.name} · {t('User ID')} {order.user_id} · #{order.id}
            </p>
            <p>{t(orderLabels[order.status])}</p>
            <div className='flex gap-2'>
              <Button
                disabled={order.status !== 'pending'}
                onClick={() => setAction('redeemed')}
              >
                {t('Confirm fulfillment')}
              </Button>
              <Button
                variant='outline'
                disabled={order.status !== 'pending'}
                onClick={() => setAction('cancelled')}
              >
                {t('Cancel and refund coins')}
              </Button>
            </div>
          </div>
        )}
        <ConfirmDialog
          open={!!action}
          onOpenChange={(open) => {
            if (!open && !close.isPending) setAction('')
          }}
          title={t('Confirm order action')}
          desc={`${order?.name ?? ''} · #${order?.id ?? ''} · ${t(action === 'redeemed' ? 'Confirm fulfillment' : 'Cancel and refund coins')}`}
          isLoading={close.isPending}
          handleConfirm={() => close.mutate()}
        />
      </CardContent>
    </Card>
  )
}

function RefundAdmin(props: { onSuccess: () => Promise<unknown> }) {
  const { t } = useTranslation()
  const [id, setId] = useState('')
  const [cents, setCents] = useState('')
  const [confirm, setConfirm] = useState(false)
  const mutation = useMutation({
    mutationFn: () =>
      activityPost('/admin/refund', {
        top_up_id: Number(id),
        refunded_cents: Number(cents),
      }),
    onSuccess: async () => {
      setConfirm(false)
      await props.onSuccess()
    },
  })
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('Reconcile refunded payment')}</CardTitle>
      </CardHeader>
      <CardContent className='space-y-3'>
        <p className='text-muted-foreground text-sm'>
          {t(
            'Enter a payment already refunded through the provider. This updates activity rewards and eligibility only. Use the cumulative refund in CNY cents.'
          )}
        </p>
        <div className='flex flex-wrap gap-2'>
          <Input
            type='number'
            className='w-40'
            aria-label={t('Top-up order ID')}
            placeholder={t('Top-up order ID')}
            value={id}
            onChange={(e) => setId(e.target.value)}
          />
          <Input
            type='number'
            className='w-48'
            aria-label={t('Refunded CNY cents')}
            placeholder={t('Refunded CNY cents')}
            value={cents}
            onChange={(e) => setCents(e.target.value)}
          />
          <Button disabled={!id || !cents} onClick={() => setConfirm(true)}>
            {t('Reconcile refund')}
          </Button>
        </div>
        <ConfirmDialog
          open={confirm}
          onOpenChange={setConfirm}
          title={t('Reconcile refund')}
          desc={`${t('Top-up order ID')} ${id} · ${cents} ${t('Refunded CNY cents')}`}
          isLoading={mutation.isPending}
          handleConfirm={() => mutation.mutate()}
        />
      </CardContent>
    </Card>
  )
}
