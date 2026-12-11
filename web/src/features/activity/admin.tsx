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
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { useStatus } from '@/hooks/use-status'
import { toIntlLocale } from '@/i18n/languages'
import { formatQuotaWithCurrency } from '@/lib/currency'
import { formatNumber } from '@/lib/format'
import { getServerErrorMessage } from '@/lib/server-error-message'
import { useAuthStore } from '@/stores/auth-store'

import {
  activityGet,
  activityPost,
  type ActivityStatus,
  type Order,
  type Prize,
  type Product,
} from './api'
import { ActivityDailySummary, ActivityUserHoldings } from './daily-summary'
import { orderLabels, prizeLabels } from './labels'
import { ActivityRecords } from './records'

const productSchema = z.object({
  priority: z.number().int().min(0).max(1000000),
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
  priority: 0,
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
  const { t } = useTranslation()
  const user = useAuthStore((s) => s.auth.user)
  const role = user?.role ?? 0
  const [tab, setTab] = useState('overview')
  return (
    <Tabs value={tab} onValueChange={(value) => setTab(String(value))}>
      <TabsList className='h-auto max-w-full flex-wrap'>
        <TabsTrigger value='overview'>{t('Overview')}</TabsTrigger>
        {role >= 100 && (
          <TabsTrigger value='settings'>{t('Settings')}</TabsTrigger>
        )}
        <TabsTrigger value='products'>{t('Products')}</TabsTrigger>
        <TabsTrigger value='fulfillment'>{t('Fulfillment')}</TabsTrigger>
        <TabsTrigger value='reconciliation'>
          {t('Activity reconciliation')}
        </TabsTrigger>
      </TabsList>
      <TabsContent value='overview' className='space-y-6 pt-4'>
        <ActivityDailySummary config={props.data.config} />
        <ActivityUserHoldings />
        <PrizeSummary />
      </TabsContent>
      {role >= 100 && (
        <TabsContent value='settings' className='pt-4'>
          <Settings
            key={props.data.config.version}
            data={props.data}
            onSuccess={props.onSuccess}
          />
        </TabsContent>
      )}
      <TabsContent value='products' className='pt-4'>
        <ProductManager onSuccess={props.onSuccess} />
      </TabsContent>
      <TabsContent value='fulfillment' className='pt-4'>
        <RedemptionAdmin onSuccess={props.onSuccess} />
      </TabsContent>
      <TabsContent value='reconciliation' className='space-y-6 pt-4'>
        <ActivityRecords admin />
        {role >= 100 && <RefundAdmin onSuccess={props.onSuccess} />}
      </TabsContent>
    </Tabs>
  )
}

function PrizeSummary() {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const user = useAuthStore((s) => s.auth.user)
  const summary = useQuery({
    queryKey: ['activity', 'admin', 'summary', user?.id],
    queryFn: () =>
      activityGet<
        { prize: string; count: number; amount: number; quota: number }[]
      >('/admin/summary'),
    staleTime: 60_000,
  })
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('Prize totals in the last 30 days')}</CardTitle>
      </CardHeader>
      <CardContent>
        {summary.isError && (
          <ErrorState
            description={getServerErrorMessage(summary.error)}
            onRetry={() => void summary.refetch()}
          />
        )}
        <StaticDataTable
          data={summary.data ?? []}
          getRowKey={(row) => row.prize}
          columns={[
            {
              id: 'prize',
              header: t('Prize'),
              cell: (row) => t(prizeLabels[row.prize] ?? row.prize),
            },
            {
              id: 'count',
              header: t('Count'),
              cell: (row) => formatNumber(row.count, locale),
            },
            {
              id: 'amount',
              header: t('Reward issued'),
              cell: (row) =>
                row.quota
                  ? formatQuotaWithCurrency(row.quota)
                  : formatNumber(row.amount, locale),
            },
          ]}
        />
      </CardContent>
    </Card>
  )
}

function Settings(props: {
  data: ActivityStatus
  onSuccess: () => Promise<unknown>
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const { status } = useStatus()
  const [config, setConfig] = useState(props.data.config)
  const [weights, setWeights] = useState<Record<string, number>>(() =>
    Object.fromEntries(
      props.data.prizes.map((prize) => [prize.key, prize.weight])
    )
  )
  const mutation = useMutation({
    mutationFn: () =>
      activityPost(
        '/admin/config',
        {
          ...config,
          weights: JSON.stringify(
            props.data.prizes.map((prize) => weights[prize.key] ?? 0)
          ),
        },
        'put'
      ),
    onSuccess: props.onSuccess,
  })
  const total = Object.values(weights).reduce((sum, value) => sum + value, 0)
  const rate = status?.usd_exchange_rate
  const groups = [
    {
      asset: 'points',
      title: 'Points',
      prizes: props.data.prizes.filter((prize) => prize.asset === 'points'),
    },
    {
      asset: 'coins',
      title: 'Shop coins',
      prizes: props.data.prizes.filter((prize) => prize.asset === 'coins'),
    },
    {
      asset: 'balance',
      title: 'API balance',
      prizes: props.data.prizes.filter((prize) => prize.asset === 'balance'),
    },
  ]
  return (
    <div className='space-y-6'>
      <Card>
        <CardHeader>
          <CardTitle>{t('Daily issuance warnings')}</CardTitle>
        </CardHeader>
        <CardContent className='space-y-3'>
          <p className='text-muted-foreground text-sm'>
            {t(
              'Set whole-unit thresholds; 0 disables a warning. Warnings do not stop rewards.'
            )}
          </p>
          {(
            [
              { key: 'budget_balance', label: 'API balance' },
              { key: 'budget_points', label: 'Points' },
              { key: 'budget_coins', label: 'Shop coins' },
            ] as const
          ).map((item) => (
            <Label
              key={item.key}
              className='flex items-center justify-between gap-4'
            >
              {t(item.label)}
              <Input
                type='number'
                min={0}
                step={1}
                className='w-40'
                value={config[item.key] ?? 0}
                onChange={(event) =>
                  setConfig({
                    ...config,
                    [item.key]: Number(event.target.value),
                  })
                }
              />
            </Label>
          ))}
          <p className='text-muted-foreground text-sm'>
            {t(
              'Base probabilities exclude the guarantee. Guaranteed draws increase the actual balance payout rate.'
            )}
          </p>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>{t('Availability')}</CardTitle>
        </CardHeader>
        <CardContent className='space-y-3'>
          {(
            [
              { key: 'enabled', label: 'Enable activities' },
              { key: 'checkin_paused', label: 'Pause check-in' },
              { key: 'draw_enabled', label: 'Enable lucky draw' },
              { key: 'shop_enabled', label: 'Enable redemptions' },
            ] as const
          ).map((item) => (
            <Label
              key={item.key}
              className='flex items-center justify-between gap-4 rounded-lg border p-3'
            >
              {t(item.label)}
              <Switch
                checked={config[item.key]}
                onCheckedChange={(checked) =>
                  setConfig({ ...config, [item.key]: checked })
                }
              />
            </Label>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('Prize pool and probabilities')}</CardTitle>
          <p className='text-muted-foreground text-sm'>
            {t(
              'Probabilities use basis points; 1 equals 0.01%. The whole pool must total 10000.'
            )}
          </p>
        </CardHeader>
        <CardContent className='space-y-5'>
          {groups.map((group) => (
            <div key={group.asset} className='space-y-2'>
              <p className='text-sm font-medium'>{t(group.title)}</p>
              <div className='grid gap-3 sm:grid-cols-2 xl:grid-cols-3'>
                {group.prizes.map((prize) => (
                  <PrizeWeight
                    key={prize.key}
                    prize={prize}
                    locale={locale}
                    value={weights[prize.key] ?? 0}
                    onChange={(value) =>
                      setWeights({ ...weights, [prize.key]: value })
                    }
                  />
                ))}
              </div>
            </div>
          ))}
          <p
            className={
              total === 10000
                ? 'text-muted-foreground text-sm'
                : 'text-destructive text-sm'
            }
          >
            {t('Total weight {{total}} / 10000', { total })}
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('Contact and currency')}</CardTitle>
        </CardHeader>
        <CardContent className='space-y-3'>
          <Label htmlFor='activity-contact'>{t('Contact administrator')}</Label>
          <Textarea
            id='activity-contact'
            value={config.contact}
            onChange={(e) => setConfig({ ...config, contact: e.target.value })}
            maxLength={2000}
          />
          <p className='text-muted-foreground text-xs'>
            {t(
              'Eligibility counts CNY payments directly. USD payments, balance codes, and administrator credits use the site rate (USD 1 = {{rate}} CNY). Other payment currencies are excluded.',
              {
                rate: rate === undefined ? '—' : formatNumber(rate, locale),
              }
            )}
          </p>
          <p className='text-muted-foreground text-xs'>
            {t(
              'Reward balance conversion is frozen when activities are first enabled.'
            )}
            {config.quota_per_balance > 0 &&
              ` ${formatQuotaWithCurrency(config.quota_per_balance)}`}
          </p>
        </CardContent>
      </Card>

      <Button
        disabled={mutation.isPending || total !== 10000}
        onClick={() => mutation.mutate()}
      >
        {t('Save settings')}
      </Button>
    </div>
  )
}

function PrizeWeight(props: {
  prize: Prize
  locale?: string
  value: number
  onChange: (value: number) => void
}) {
  const { t } = useTranslation()
  const label = t(prizeLabels[props.prize.key] ?? props.prize.key)
  return (
    <div className='rounded-lg border p-3'>
      <div className='flex items-center justify-between gap-2'>
        <Label htmlFor={`weight-${props.prize.key}`}>{label}</Label>
        <span className='text-muted-foreground text-xs tabular-nums'>
          {formatNumber(props.value / 100, props.locale)}%
        </span>
      </div>
      {props.prize.asset === 'coins' && (
        <p className='text-muted-foreground mt-1 text-xs'>
          {props.prize.min}–{props.prize.max} {t('Shop coins')}
        </p>
      )}
      <Input
        id={`weight-${props.prize.key}`}
        type='number'
        min={0}
        max={10000}
        step={1}
        className='mt-2'
        value={props.value}
        onChange={(e) => props.onChange(Number(e.target.value))}
      />
    </div>
  )
}

function ProductManager(props: { onSuccess: () => Promise<unknown> }) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const user = useAuthStore((s) => s.auth.user)
  const [editing, setEditing] = useState<Product | null>(null)
  const query = useQuery({
    queryKey: ['activity', 'admin', 'products', user?.id],
    queryFn: () => activityGet<Product[]>('/admin/products'),
  })
  return (
    <Card>
      <CardHeader className='flex-row items-center justify-between'>
        <CardTitle>{t('Manage products')}</CardTitle>
        <Button onClick={() => setEditing({ ...blankProduct })}>
          {t('Add product')}
        </Button>
      </CardHeader>
      <CardContent>
        <p className='text-muted-foreground mb-3 text-xs'>
          {t(
            'Higher priority appears first. Equal priorities show newer products first. Use 0–1000000.'
          )}
        </p>
        {query.isError && (
          <ErrorState
            description={getServerErrorMessage(query.error)}
            onRetry={() => void query.refetch()}
          />
        )}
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
              id: 'priority',
              header: t('Display priority'),
              cell: (row) => (
                <ProductPriority
                  key={`${row.id}-${row.version}`}
                  product={row}
                  onSuccess={props.onSuccess}
                />
              ),
            },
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
        {editing && (
          <ProductEditor
            product={editing}
            onClose={() => setEditing(null)}
            onSuccess={props.onSuccess}
          />
        )}
      </CardContent>
    </Card>
  )
}

function ProductPriority(props: {
  product: Product
  onSuccess: () => Promise<unknown>
}) {
  const { t } = useTranslation()
  const form = useForm<{ priority: number }>({
    resolver: zodResolver(productSchema.pick({ priority: true })),
    defaultValues: { priority: props.product.priority ?? 0 },
    mode: 'onChange',
  })
  const priority = form.watch('priority')
  const mutation = useMutation({
    mutationFn: (values: { priority: number }) =>
      activityPost('/admin/products', { ...props.product, ...values }),
    onSuccess: props.onSuccess,
  })
  return (
    <form
      className='flex items-center gap-2'
      onSubmit={form.handleSubmit((values) => {
        if (
          !mutation.isPending &&
          values.priority !== (props.product.priority ?? 0)
        ) {
          mutation.mutate(values)
        }
      })}
    >
      <Input
        type='number'
        min={0}
        max={1000000}
        step={1}
        className='w-28'
        aria-label={t('Display priority for {{name}}', {
          name: props.product.name,
        })}
        title={t(
          'Higher priority appears first. Equal priorities show newer products first. Use 0–1000000.'
        )}
        aria-invalid={!!form.formState.errors.priority}
        disabled={mutation.isPending}
        {...form.register('priority', { valueAsNumber: true })}
      />
      <Button
        type='submit'
        size='sm'
        variant='outline'
        disabled={
          !form.formState.isValid ||
          mutation.isPending ||
          priority === (props.product.priority ?? 0)
        }
      >
        {t('Save')}
      </Button>
    </form>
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
    defaultValues: { ...props.product, priority: props.product.priority ?? 0 },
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
              { key: 'priority', label: 'Display priority' },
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
        <p className='text-muted-foreground text-xs'>
          {t(
            'Higher priority appears first. Equal priorities show newer products first. Use 0–1000000.'
          )}
        </p>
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
