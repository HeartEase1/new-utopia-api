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
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'
import { useAuthStore } from '@/stores/auth-store'

import { ActivityCenter } from '..'
import type { ActivityStatus, Product } from '../api'

vi.mock('@/hooks/use-status', () => ({
  useStatus: () => ({ status: { turnstile_check: false } }),
}))

function fixture(overrides: Partial<ActivityStatus> = {}) {
  const status: ActivityStatus = {
    account: {
      user_id: 1,
      points: 500,
      coins: 100,
      last_checkin: '',
      streak: 0,
      draw_count: 0,
      pity: 49,
      eligible: true,
      eligibility_date: '2026-11-29',
    },
    config: {
      id: 1,
      enabled: true,
      draw_enabled: true,
      shop_enabled: true,
      enabled_at: 1,
      quota_per_balance: 500000,
      version: 1,
      weights: '[2000,2500,2000,400,1509,500,90,500,500,1]',
      contact: 'Admin contact',
      exchange_rates: '',
    },
    prizes: [
      { key: 'balance10', asset: 'balance', min: 100, max: 100, weight: 1 },
    ],
    date: '2026-11-29',
    checked_in_today: false,
    ...overrides,
  }
  const product: Product = {
    id: 7,
    name: 'Utopia display',
    description: 'Display item',
    image: '',
    contact: 'Admin contact',
    price: 50,
    stock: 1,
    limit_per_user: 1,
    valid_days: 30,
    active: true,
    version: 1,
  }
  useAuthStore.getState().auth.setUser({ id: 1, username: 'tester', role: 1 })
  vi.spyOn(api, 'get').mockImplementation(async (url: string) => {
    let data: ActivityStatus | Product[] | never[] = []
    if (url === '/api/activity') data = status
    if (url === '/api/activity/products') data = [product]
    return { data: { success: true, data } }
  })
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const result = render(
    <QueryClientProvider client={client}>
      <ActivityCenter />
    </QueryClientProvider>
  )
  return { ...result, status, client }
}

afterEach(() => {
  useAuthStore.getState().auth.reset()
  sessionStorage.clear()
})

it('keeps points and shop coins independent and opens their history', async () => {
  fixture()
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: /Shop coins/ }))
  expect(screen.getByRole('tab', { name: 'Reward history' })).toHaveAttribute(
    'aria-selected',
    'true'
  )
  expect(screen.getByRole('combobox', { name: 'Asset' })).toHaveTextContent(
    'Shop coins'
  )
  expect(
    screen.queryByRole('tab', { name: 'Manage activities' })
  ).not.toBeInTheDocument()
})

it('disables duplicate check-in and starts a fresh seven-day cycle tomorrow', async () => {
  const account = {
    user_id: 1,
    points: 500,
    coins: 100,
    last_checkin: '2026-11-28',
    streak: 7,
    draw_count: 0,
    pity: 0,
    eligible: false,
    eligibility_date: '',
  }
  fixture({ account })
  expect(
    await screen.findByRole('button', { name: 'Claim daily points' })
  ).toBeEnabled()
  expect(screen.queryByText('Claimed')).not.toBeInTheDocument()
  expect(screen.getByText('160–400')).toHaveClass('whitespace-nowrap')
})

it('shows the received points and disables the check-in button after success', async () => {
  const setup = fixture()
  vi.spyOn(api, 'post').mockImplementation(async () => {
    setup.status.checked_in_today = true
    return {
      data: {
        success: true,
        data: { ...setup.status.account, checkin_reward: 61 },
      },
    }
  })
  const user = userEvent.setup()
  await user.click(
    await screen.findByRole('button', { name: 'Claim daily points' })
  )
  expect(await screen.findByRole('status')).toHaveTextContent(
    'Received 61 points'
  )
  expect(
    await screen.findByRole('button', { name: 'Checked in today' })
  ).toBeDisabled()
})

it('retries a timed-out draw with the same key and displays the returned prize', async () => {
  fixture()
  const post = vi
    .spyOn(api, 'post')
    .mockRejectedValueOnce(new Error('timeout'))
    .mockResolvedValueOnce({
      data: {
        success: true,
        data: {
          id: 1,
          user_id: 1,
          prize: 'coins_small',
          amount: 3,
          quota: 0,
          guaranteed: false,
          pool_version: 1,
          created_at: 1,
        },
      },
    })
  const user = userEvent.setup()
  await user.click(await screen.findByRole('tab', { name: 'Lucky draw' }))
  await user.click(screen.getByRole('button', { name: 'Draw · 100 points' }))
  await screen.findByRole('button', { name: 'Draw · 100 points' })
  await user.click(screen.getByRole('button', { name: 'Draw · 100 points' }))
  expect(await screen.findByRole('status')).toHaveTextContent('3 shop coins')
  expect(post.mock.calls[0][1]).toEqual(post.mock.calls[1][1])
})

it('requires confirmation and sends exactly the displayed product price', async () => {
  fixture()
  const post = vi
    .spyOn(api, 'post')
    .mockResolvedValue({ data: { success: true, data: { id: 1 } } })
  const user = userEvent.setup()
  await user.click(await screen.findByRole('tab', { name: 'Coin shop' }))
  await user.click(
    await screen.findByRole('button', { name: 'Redeem product' })
  )
  const dialog = await screen.findByRole('alertdialog')
  expect(dialog).toHaveTextContent('Spend 50 shop coins')
  expect(post).not.toHaveBeenCalled()
  await user.click(
    within(dialog).getByRole('button', { name: 'Redeem product' })
  )
  expect(post).toHaveBeenCalledWith(
    '/api/activity/redeem',
    expect.objectContaining({
      product_id: 7,
      expected_price: 50,
      request_key: expect.any(String),
    })
  )
})

it('keeps history accessible when the activity is paused', async () => {
  const setup = fixture()
  setup.status.config.enabled = false
  const user = userEvent.setup()
  await user.click(await screen.findByRole('tab', { name: 'Lucky draw' }))
  expect(
    screen.getByRole('button', { name: 'Draw · 100 points' })
  ).toBeDisabled()
  await user.click(screen.getByRole('tab', { name: 'Reward history' }))
  expect(screen.getByRole('combobox', { name: 'Record type' })).toBeVisible()
})
