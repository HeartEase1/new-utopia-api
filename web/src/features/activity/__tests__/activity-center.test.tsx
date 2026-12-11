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
import { render, screen, within, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { afterEach, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'
import { useAuthStore } from '@/stores/auth-store'

import { ActivityCenter } from '..'
import {
  activityRequestKey,
  activityGet,
  activityPost,
  type ActivityStatus,
  type Product,
  type Winners,
} from '../api'

vi.mock('@/hooks/use-status', () => ({
  useStatus: () => ({
    status: { turnstile_check: false, usd_exchange_rate: 7.2 },
  }),
}))

function fixture(
  overrides: Partial<ActivityStatus> = {},
  winners: Winners = { winners: [], balance_count: 0 }
) {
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
    },
    prizes: [
      { key: 'balance10', asset: 'balance', min: 100, max: 100, weight: 1 },
    ],
    date: '2026-11-29',
    checked_in_today: false,
    group_allowed: true,
    checkin_claimed: 0,
    rules: {
      checkin_cycle: 7,
      checkin_min: 40,
      checkin_max: 100,
      checkin_bonus_min: 160,
      checkin_bonus_max: 400,
      draw_cost: 100,
      draw_limit: 10,
      batch_size: 10,
      pity_after: 50,
      points_per_cny: 10,
      eligibility_cents: 1000,
    },
    ...overrides,
  }
  const product: Product = {
    priority: 0,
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
    let data: unknown = []
    if (url === '/api/activity') data = status
    if (url === '/api/activity/products') data = [product]
    if (url === '/api/activity/winners') data = winners
    if (url.startsWith('/api/activity/result/')) data = null
    if (url === '/api/activity/admin/daily-summary') {
      data = {
        date: status.date,
        updated_at: 1,
        points: 0,
        coins: 0,
        pending_orders: 0,
        draws: [],
        holdings: { points: 12000, coins: 850 },
      }
    }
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
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('keeps distinct retry keys without crypto.randomUUID until each operation completes', () => {
  vi.stubGlobal('crypto', {
    getRandomValues: crypto.getRandomValues.bind(crypto),
  })
  const draw = activityRequestKey(1, 'draw')
  const redeem = activityRequestKey(1, 'redeem')
  const otherUser = activityRequestKey(2, 'draw')
  expect(draw.key.length).toBeGreaterThanOrEqual(16)
  expect(draw.key.length).toBeLessThanOrEqual(60)
  expect(draw.key).not.toContain('#')
  expect(new Set([draw.key, redeem.key, otherUser.key]).size).toBe(3)
  expect(activityRequestKey(1, 'draw').key).toBe(draw.key)
  draw.complete()
  expect(activityRequestKey(1, 'draw').key).not.toBe(draw.key)
  expect(activityRequestKey(1, 'redeem').key).toBe(redeem.key)
})

it('shows the recharge rejection without crypto.randomUUID and clears the rejected draw', async () => {
  vi.stubGlobal('crypto', {
    getRandomValues: crypto.getRandomValues.bind(crypto),
  })
  const setup = fixture()
  setup.status.account.eligible = false
  setup.status.account.eligibility_date = ''
  const message =
    'Add at least CNY 10 in eligible wallet funding in the last 7 days to participate'
  const notification = vi.spyOn(toast, 'error')
  const post = vi.spyOn(api, 'post').mockResolvedValue({
    data: { success: false, message, message_key: message },
  })
  const user = userEvent.setup()
  await user.click(await screen.findByRole('tab', { name: 'Lucky draw' }))
  await user.click(screen.getByRole('button', { name: /Single draw/ }))
  await waitFor(() => expect(notification).toHaveBeenCalledWith(message))
  expect(post).toHaveBeenCalledExactlyOnceWith('/api/activity/draw', {
    request_key: expect.any(String),
    count: 1,
  })
  expect(sessionStorage.getItem('activity-request-1-draw')).toBeNull()
  expect(sessionStorage.getItem('activity-intent-1-draw')).toBeNull()
  expect(
    screen.queryByRole('button', { name: 'Recover previous operation' })
  ).not.toBeInTheDocument()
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

it('lets other groups browse activities with participation actions disabled', async () => {
  fixture({ group_allowed: false })
  const user = userEvent.setup()
  expect(
    await screen.findByText(
      'Only users in the default account group can participate in activities'
    )
  ).toBeVisible()
  expect(
    screen.getByRole('button', { name: 'Claim daily points' })
  ).toBeDisabled()
  await user.click(screen.getByRole('tab', { name: 'Lucky draw' }))
  expect(screen.getByRole('button', { name: /Single draw/ })).toBeDisabled()
  expect(screen.getByRole('button', { name: /Ten-draw/ })).toBeDisabled()
  await user.click(screen.getByRole('tab', { name: 'Coin shop' }))
  expect(
    await screen.findByRole('button', { name: 'Redeem product' })
  ).toBeDisabled()
  await user.click(screen.getByRole('tab', { name: 'Reward history' }))
  expect(screen.getByRole('combobox', { name: 'Asset' })).toBeVisible()
})

it('shows the days already claimed in the running cycle', async () => {
  fixture({
    checkin_claimed: 3,
    account: {
      user_id: 1,
      points: 500,
      coins: 100,
      last_checkin: '2026-11-28',
      streak: 3,
      draw_count: 0,
      pity: 0,
      eligible: false,
      eligibility_date: '',
    },
  })
  const claimed = await screen.findAllByText('Claimed')
  expect(claimed).toHaveLength(3)
  expect(screen.getAllByText('Pending')).toHaveLength(4)
  expect(
    screen.getByRole('button', { name: 'Claim daily points' })
  ).toBeEnabled()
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

it('starts a fresh visible cycle after yesterday completed seven days', async () => {
  fixture({ checked_in_today: false, checkin_claimed: 7 })
  expect(await screen.findAllByText('Pending')).toHaveLength(7)
  expect(screen.queryByText('Claimed')).not.toBeInTheDocument()
  expect(
    screen.getByRole('button', { name: 'Claim daily points' })
  ).toBeEnabled()
})

it('retries a timed-out draw with the same key and reveals the returned prize', async () => {
  fixture()
  const draw = {
    id: 1,
    user_id: 1,
    prize: 'coins_small',
    amount: 3,
    quota: 0,
    guaranteed: false,
    pool_version: 1,
    created_at: 1,
  }
  const post = vi
    .spyOn(api, 'post')
    .mockRejectedValueOnce({
      isAxiosError: true,
      code: 'ECONNABORTED',
      message: 'timeout',
    })
    .mockResolvedValueOnce({ data: { success: true, data: [draw] } })
  const user = userEvent.setup()
  await user.click(await screen.findByRole('tab', { name: 'Lucky draw' }))
  await user.click(screen.getByRole('button', { name: /Single draw/ }))
  await user.click(
    await screen.findByRole('button', { name: 'Recover previous operation' })
  )
  expect(await screen.findByRole('status')).toHaveTextContent('+3 Shop coins')
  expect(post.mock.calls[0][1]).toEqual(post.mock.calls[1][1])
})

it('preserves the original ten-draw intent after timeout and remount', async () => {
  const setup = fixture()
  setup.status.account.points = 5000
  const post = vi.spyOn(api, 'post').mockRejectedValueOnce(new Error('timeout'))
  const user = userEvent.setup()
  await user.click(await screen.findByRole('tab', { name: 'Lucky draw' }))
  await user.click(screen.getByRole('button', { name: /Ten-draw/ }))
  await screen.findByRole('button', { name: 'Recover previous operation' })
  await user.click(screen.getByRole('tab', { name: 'Check-in' }))
  await user.click(screen.getByRole('tab', { name: 'Lucky draw' }))
  expect(screen.getByRole('button', { name: /Single draw/ })).toBeDisabled()
  post.mockResolvedValueOnce({
    data: {
      success: true,
      data: Array.from({ length: 10 }, (_, i) => ({
        id: i + 1,
        prize: 'points50',
        amount: 50,
        quota: 0,
      })),
    },
  })
  await user.click(
    screen.getByRole('button', { name: 'Recover previous operation' })
  )
  await screen.findByRole('dialog')
  expect(post.mock.calls[1][1]).toEqual(post.mock.calls[0][1])
  expect(post.mock.calls[1][1]).toMatchObject({ count: 10 })
})

it('shows Retry-After cooldown on 429 and blocks extra draws', async () => {
  fixture()
  const post = vi.spyOn(api, 'post').mockRejectedValue({
    isAxiosError: true,
    response: { status: 429, headers: { 'retry-after': '12' } },
  })
  const user = userEvent.setup()
  await user.click(await screen.findByRole('tab', { name: 'Lucky draw' }))
  await user.click(screen.getByRole('button', { name: /Single draw/ }))
  expect(
    await screen.findByText('Too many requests. Retry in 12 seconds.')
  ).toBeInTheDocument()
  const retry = screen.getByRole('button', {
    name: 'Recover previous operation',
  })
  expect(retry).toBeDisabled()
  await user.click(retry)
  expect(post).toHaveBeenCalledTimes(1)
})

it('recovers a committed result without posting another draw, even when paused', async () => {
  const setup = fixture()
  const post = vi.spyOn(api, 'post').mockRejectedValueOnce(new Error('timeout'))
  const user = userEvent.setup()
  await user.click(await screen.findByRole('tab', { name: 'Lucky draw' }))
  await user.click(screen.getByRole('button', { name: /Single draw/ }))
  await screen.findByRole('button', { name: 'Recover previous operation' })
  setup.status.config.draw_enabled = false
  const get = vi.mocked(api.get).getMockImplementation()
  if (!get) throw new Error('The fixture must provide the API boundary')
  vi.mocked(api.get).mockImplementation(async (url, config) => {
    if (url === '/api/activity/result/draw') {
      return {
        data: {
          success: true,
          data: [{ id: 42, prize: 'coins_small', amount: 3, quota: 0 }],
        },
      }
    }
    return get(url, config)
  })
  await user.click(
    screen.getByRole('button', { name: 'Recover previous operation' })
  )
  expect(await screen.findByRole('status')).toHaveTextContent('+3 Shop coins')
  expect(post).toHaveBeenCalledTimes(1)
  expect(sessionStorage.getItem('activity-request-1-draw')).toBeNull()
})

it('retains the original product and price when recovering a redemption', async () => {
  fixture()
  const post = vi.spyOn(api, 'post').mockRejectedValueOnce(new Error('timeout'))
  const user = userEvent.setup()
  await user.click(await screen.findByRole('tab', { name: 'Coin shop' }))
  await user.click(
    await screen.findByRole('button', { name: 'Redeem product' })
  )
  const confirm = await screen.findByRole('alertdialog')
  await user.click(
    within(confirm).getByRole('button', { name: 'Redeem product' })
  )
  await screen.findByRole('button', { name: 'Recover previous operation' })
  expect(screen.getByRole('button', { name: 'Redeem product' })).toBeDisabled()
  post.mockResolvedValueOnce({
    data: {
      success: true,
      data: {
        id: 9,
        name: 'Utopia display',
        price: 50,
        expires_at: 1,
        code: 'test-redemption-code',
      },
    },
  })
  await user.click(
    screen.getByRole('button', { name: 'Recover previous operation' })
  )
  await screen.findByRole('dialog', { name: 'Redemption confirmed' })
  expect(post.mock.calls[1][1]).toEqual(post.mock.calls[0][1])
  expect(post.mock.calls[1][1]).toMatchObject({
    product_id: 7,
    expected_price: 50,
  })
})

it('pauses check-in independently and explains daily coin settlement', async () => {
  const setup = fixture()
  setup.status.config.checkin_paused = true
  expect(
    await screen.findByRole('button', { name: 'Claim daily points' })
  ).toBeDisabled()
  expect(screen.getByText('Check-in is paused')).toBeInTheDocument()
  const user = userEvent.setup()
  await user.click(screen.getByRole('tab', { name: 'Coin shop' }))
  expect(
    await screen.findByRole('button', { name: 'Redeem product' })
  ).toBeEnabled()
  expect(screen.getByText(/91.78 earns 91 coins/)).toBeInTheDocument()
})

it('shows sitewide holdings and looks up a user only on submit', async () => {
  fixture()
  useAuthStore.getState().auth.setUser({ id: 1, username: 'root', role: 100 })
  const get = vi.mocked(api.get).getMockImplementation()
  if (!get) throw new Error('Missing API fixture')
  vi.mocked(api.get).mockImplementation(async (url, config) => {
    if (url === '/api/activity/admin/user-holdings') {
      if (
        (config?.params as { user_id?: string } | undefined)?.user_id === '7'
      ) {
        return {
          data: {
            success: true,
            data: {
              user_id: 7,
              username: 'coin-holder',
              points: 321,
              coins: 75,
            },
          },
        }
      }
      return { data: { success: false, message: 'User does not exist' } }
    }
    return get(url, config)
  })
  const user = userEvent.setup()
  await user.click(
    await screen.findByRole('tab', { name: 'Manage activities' })
  )
  const holdings = await screen.findByRole('region', {
    name: 'Sitewide activity balances',
  })
  expect(within(holdings).getByText('12,000')).toBeVisible()
  expect(within(holdings).getByText('850')).toBeVisible()
  const input = screen.getByRole('textbox', { name: 'User ID' })
  const search = screen.getByRole('button', { name: 'Search' })
  await user.type(input, 'abc')
  await user.click(search)
  expect(await screen.findByText('Invalid parameters')).toBeVisible()
  await user.clear(input)
  await user.type(input, '7')
  expect(
    vi
      .mocked(api.get)
      .mock.calls.some(([url]) => url === '/api/activity/admin/user-holdings')
  ).toBe(false)
  await user.click(search)
  expect(await screen.findByText('coin-holder · #7')).toBeVisible()
  expect(screen.getByText('321')).toBeVisible()
  expect(screen.getByText('75')).toBeVisible()
  await user.clear(input)
  await user.type(input, '8')
  await user.click(search)
  expect(await screen.findByText('User does not exist')).toBeVisible()
  expect(screen.queryByText('coin-holder · #7')).not.toBeInTheDocument()
})

it('shows saved eligibility without querying consumption or payment totals', async () => {
  const setup = fixture()
  setup.status.account.eligibility_cents = 1200
  expect(
    await screen.findByText(/CNY 12 \/ 10 in eligible funding/)
  ).toBeInTheDocument()
  expect(
    vi
      .mocked(api.get)
      .mock.calls.every(
        ([url]) =>
          url === '/api/activity' || url === '/api/activity/records/entries'
      )
  ).toBe(true)
})

it('opens linked details on demand from a history row', async () => {
  const setup = fixture()
  const entry = {
    id: 3,
    user_id: 1,
    asset: 'points',
    delta: -100,
    balance: 400,
    source: 'draw_cost',
    reference: 'original-draw-reference',
    created_at: 1,
  }
  vi.mocked(api.get).mockImplementation(async (url) => {
    let data: unknown = []
    if (url === '/api/activity') data = setup.status
    if (url === '/api/activity/records/entries') data = [entry]
    if (url === '/api/activity/records/entries/3') {
      data = {
        entries: [entry],
        draws: [
          { id: 8, prize: 'coins_small', amount: 3, quota: 0, pool_version: 2 },
        ],
        orders: [],
      }
    }
    return { data: { success: true, data } }
  })
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: /Shop coins/ }))
  await user.click(await screen.findByRole('button', { name: 'Details' }))
  const dialog = await screen.findByRole('dialog', { name: 'Record details' })
  expect(
    await within(dialog).findByText('Change: -100 · Balance after: 400')
  ).toBeInTheDocument()
  expect(within(dialog).getByText('Pool version: 2')).toBeInTheDocument()
})

it('sends one request for a ten-draw and reveals every prize', async () => {
  fixture({
    account: {
      user_id: 1,
      points: 5000,
      coins: 100,
      last_checkin: '',
      streak: 0,
      draw_count: 0,
      pity: 0,
      eligible: true,
      eligibility_date: '2026-11-29',
    },
  })
  const draws = Array.from({ length: 10 }, (_, index) => ({
    id: index + 1,
    user_id: 1,
    prize: index === 9 ? 'balance1' : 'points50',
    amount: index === 9 ? 10 : 50,
    quota: index === 9 ? 1000 : 0,
    guaranteed: index === 9,
    pool_version: 1,
    created_at: 1,
  }))
  const post = vi
    .spyOn(api, 'post')
    .mockResolvedValue({ data: { success: true, data: draws } })
  const user = userEvent.setup()
  await user.click(await screen.findByRole('tab', { name: 'Lucky draw' }))
  await user.click(screen.getByRole('button', { name: /Ten-draw/ }))
  expect(post).toHaveBeenCalledExactlyOnceWith('/api/activity/draw', {
    request_key: expect.any(String),
    count: 10,
  })
  const dialog = await screen.findByRole('dialog')
  expect(within(dialog).getByRole('status')).toHaveTextContent('+450 Points')
  expect(within(dialog).getAllByText('+50')).toHaveLength(9)
  expect(dialog).toHaveTextContent('Big win!')
  // The same results also sit right under the wheel, without scrolling.
  expect(screen.getAllByText('+50')).toHaveLength(18)
})

it('disables the ten-draw when today has fewer than ten draws left', async () => {
  fixture({
    account: {
      user_id: 1,
      points: 5000,
      coins: 100,
      last_checkin: '',
      streak: 0,
      draw_count: 6,
      pity: 0,
      eligible: true,
      eligibility_date: '2026-11-29',
    },
  })
  const user = userEvent.setup()
  await user.click(await screen.findByRole('tab', { name: 'Lucky draw' }))
  expect(screen.getByRole('button', { name: /Ten-draw/ })).toBeDisabled()
  expect(screen.getByText('A ten-draw needs 10 draws left today')).toBeVisible()
  expect(screen.getByRole('button', { name: /Single draw/ })).toBeEnabled()
})

it('explains why the draw is unavailable instead of only disabling the button', async () => {
  fixture({
    account: {
      user_id: 1,
      points: 50,
      coins: 100,
      last_checkin: '',
      streak: 0,
      draw_count: 0,
      pity: 0,
      eligible: true,
      eligibility_date: '2026-11-29',
    },
  })
  const user = userEvent.setup()
  await user.click(await screen.findByRole('tab', { name: 'Lucky draw' }))
  expect(screen.getByRole('note')).toHaveTextContent(
    'You need 100 points to draw'
  )
  expect(screen.getByRole('button', { name: /Single draw/ })).toBeDisabled()
})

it.each([
  { name: 'recharge invalidates a rejection', date: '', eligible: false },
  { name: 'yesterday was ineligible', date: '2026-11-28', eligible: false },
  { name: 'yesterday was eligible', date: '2026-11-28', eligible: true },
])(
  'lets the server recheck eligibility when $name',
  async ({ date, eligible }) => {
    fixture({
      account: {
        user_id: 1,
        points: 500,
        coins: 100,
        last_checkin: '',
        streak: 0,
        draw_count: 0,
        pity: 0,
        eligible,
        eligibility_date: date,
      },
    })
    const user = userEvent.setup()
    await user.click(await screen.findByRole('tab', { name: 'Lucky draw' }))
    expect(screen.getByRole('button', { name: /Single draw/ })).toBeEnabled()
    await user.click(await screen.findByRole('tab', { name: 'Coin shop' }))
    expect(screen.getByRole('button', { name: 'Redeem product' })).toBeEnabled()
    expect(
      screen.queryByText('Eligible for draws and redemptions today')
    ).not.toBeInTheDocument()
  }
)

it('blocks draws and redemptions after today’s confirmed eligibility rejection', async () => {
  const setup = fixture()
  setup.status.account.eligible = false
  const user = userEvent.setup()
  await user.click(await screen.findByRole('tab', { name: 'Lucky draw' }))
  expect(screen.getByRole('button', { name: /Single draw/ })).toBeDisabled()
  await user.click(await screen.findByRole('tab', { name: 'Coin shop' }))
  expect(screen.getByRole('button', { name: 'Redeem product' })).toBeDisabled()
})

it('requires confirmation and sends exactly the displayed product price', async () => {
  fixture()
  const post = vi.spyOn(api, 'post').mockResolvedValue({
    data: {
      success: true,
      data: {
        id: 1,
        name: 'Utopia display',
        code: 'a'.repeat(48),
        contact: 'Admin contact',
        expires_at: 1_900_000_000,
      },
    },
  })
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
  expect(await screen.findByText('a'.repeat(48))).toBeVisible()
})

it('reveals every ten-draw result immediately when the animation is skipped', async () => {
  vi.spyOn(window, 'matchMedia').mockReturnValue({
    matches: false,
  } as MediaQueryList)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  fixture({
    account: {
      user_id: 1,
      points: 5000,
      coins: 100,
      last_checkin: '',
      streak: 0,
      draw_count: 0,
      pity: 0,
      eligible: true,
      eligibility_date: '2026-11-29',
    },
  })
  const draws = Array.from({ length: 10 }, (_, index) => ({
    id: index + 1,
    user_id: 1,
    prize: 'points50',
    amount: 50,
    quota: 0,
    guaranteed: false,
    pool_version: 1,
    created_at: 1,
  }))
  vi.spyOn(api, 'post').mockResolvedValue({
    data: { success: true, data: draws },
  })
  const user = userEvent.setup()
  await user.click(await screen.findByRole('tab', { name: 'Lucky draw' }))
  await user.click(screen.getByRole('button', { name: /Ten-draw/ }))
  await user.click(
    await screen.findByRole('button', { name: 'Skip animation' })
  )
  expect(screen.queryByRole('button', { name: 'Skip animation' })).toBeNull()
  const dialog = await screen.findByRole('dialog')
  expect(within(dialog).getAllByText('+50')).toHaveLength(10)
  expect(within(dialog).getByRole('status')).toHaveTextContent('+500 Points')
})

it('shows only masked recent wins and falls back to the real total', async () => {
  fixture(
    {},
    {
      winners: [
        { id: 2, name: '张***三', prize: 'balance1', amount: 10, quota: 1000 },
        { id: 1, name: 'l***r', prize: 'coins_large', amount: 15, quota: 0 },
      ],
      balance_count: 3,
    }
  )
  const user = userEvent.setup()
  await user.click(await screen.findByRole('tab', { name: 'Lucky draw' }))
  expect(await screen.findByText('Recent big wins')).toBeVisible()
  expect(screen.getByText('张***三')).toBeVisible()
  expect(screen.getByText('l***r')).toBeVisible()
})

it('replaces an empty winner feed with the 30-day balance total', async () => {
  fixture({}, { winners: [], balance_count: 7 })
  const user = userEvent.setup()
  await user.click(await screen.findByRole('tab', { name: 'Lucky draw' }))
  expect(
    await screen.findByText('Balance rewards sent in the last 30 days: 7')
  ).toBeVisible()
  expect(screen.queryByText('Recent big wins')).toBeNull()
})

it('keeps history accessible when the activity is paused', async () => {
  const setup = fixture()
  setup.status.config.enabled = false
  const user = userEvent.setup()
  await user.click(await screen.findByRole('tab', { name: 'Lucky draw' }))
  expect(screen.getByRole('button', { name: /Single draw/ })).toBeDisabled()
  expect(screen.getByRole('note')).toHaveTextContent('Drawing is paused')
  await user.click(screen.getByRole('tab', { name: 'Reward history' }))
  expect(screen.getByRole('combobox', { name: 'Record type' })).toBeVisible()
})

it('groups administrator settings and reuses the site exchange rate', async () => {
  fixture()
  useAuthStore.getState().auth.setUser({ id: 1, username: 'root', role: 100 })
  const user = userEvent.setup()
  await user.click(
    await screen.findByRole('tab', { name: 'Manage activities' })
  )
  await user.click(await screen.findByRole('tab', { name: 'Settings' }))
  expect(screen.getByText('Availability')).toBeVisible()
  expect(screen.getByText('Prize pool and probabilities')).toBeVisible()
  expect(screen.getByText('Contact and currency')).toBeVisible()
  expect(screen.queryByLabelText('CNY exchange rates')).not.toBeInTheDocument()
  expect(screen.getByText(/USD 1 = 7\.2 CNY/, { exact: false })).toBeVisible()
})

it('keeps probabilities in the rules dialog instead of on the wheel', async () => {
  fixture()
  const user = userEvent.setup()
  await user.click(await screen.findByRole('tab', { name: 'Lucky draw' }))
  expect(screen.getByRole('img', { name: 'Prize pool' })).toBeVisible()
  expect(screen.queryByText('0.01%')).not.toBeInTheDocument()
  await user.click(
    screen.getByRole('button', { name: 'Draw rules and probabilities' })
  )
  expect(
    within(await screen.findByRole('dialog')).getByText('0.01%')
  ).toBeVisible()
  await user.keyboard('{Escape}')
  await waitFor(() =>
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  )
})

it('uses the server prize with reduced motion and sends no reward fields', async () => {
  vi.spyOn(window, 'matchMedia').mockReturnValue({
    matches: true,
  } as MediaQueryList)
  fixture()
  const post = vi.spyOn(api, 'post').mockResolvedValue({
    data: {
      success: true,
      data: [
        {
          id: 1,
          user_id: 1,
          prize: 'balance10',
          amount: 100,
          quota: 5000000,
          guaranteed: false,
          pool_version: 1,
          created_at: 1,
        },
      ],
    },
  })
  const user = userEvent.setup()
  await user.click(await screen.findByRole('tab', { name: 'Lucky draw' }))
  await user.click(screen.getByRole('button', { name: /Single draw/ }))
  expect(await screen.findByRole('status')).toHaveTextContent('This round')
  expect(post).toHaveBeenCalledExactlyOnceWith('/api/activity/draw', {
    request_key: expect.any(String),
    count: 1,
  })
})

it('reports a server rejection and restores the draw button', async () => {
  fixture()
  const notification = vi.spyOn(toast, 'error')
  vi.spyOn(api, 'post').mockResolvedValue({
    data: { success: false, message: 'Insufficient points' },
  })
  const user = userEvent.setup()
  await user.click(await screen.findByRole('tab', { name: 'Lucky draw' }))
  await user.click(screen.getByRole('button', { name: /Single draw/ }))
  await waitFor(() => expect(notification).toHaveBeenCalled())
  expect(
    await screen.findByRole('button', { name: /Single draw/ })
  ).toBeEnabled()
  expect(screen.queryByRole('status')).not.toBeInTheDocument()
})

it('blocks extra clicks while spinning and finishes when the animation is skipped', async () => {
  vi.spyOn(window, 'matchMedia').mockReturnValue({
    matches: false,
  } as MediaQueryList)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  fixture()
  const post = vi.spyOn(api, 'post').mockResolvedValue({
    data: {
      success: true,
      data: [
        {
          id: 2,
          user_id: 1,
          prize: 'balance10',
          amount: 100,
          quota: 5000000,
          guaranteed: false,
          pool_version: 1,
          created_at: 1,
        },
      ],
    },
  })
  const user = userEvent.setup()
  await user.click(await screen.findByRole('tab', { name: 'Lucky draw' }))
  await user.click(screen.getByRole('button', { name: /Single draw/ }))
  const spinButton = await screen.findByRole('button', { name: /Single draw/ })
  expect(spinButton).toBeDisabled()
  await user.click(spinButton)
  expect(post).toHaveBeenCalledTimes(1)
  await user.click(
    await screen.findByRole('button', { name: 'Skip animation' })
  )
  expect(screen.queryByRole('button', { name: 'Skip animation' })).toBeNull()
  const dialog = await screen.findByRole('dialog')
  expect(within(dialog).getByRole('status')).toHaveTextContent('This round')
  await user.click(within(dialog).getByRole('button', { name: 'Collect' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(screen.getByRole('button', { name: /Single draw/ })).toBeEnabled()
})

it('lists the eligibility, cost, limit and guarantee rules with live numbers', async () => {
  fixture()
  const user = userEvent.setup()
  await user.click(await screen.findByRole('tab', { name: 'Lucky draw' }))
  await user.click(
    screen.getByRole('button', { name: 'Draw rules and probabilities' })
  )
  const dialog = await screen.findByRole('dialog')
  expect(dialog).toHaveTextContent(
    'CNY 10 in the last 7 days from online recharges, balance codes, or administrator credits'
  )
  expect(dialog).toHaveTextContent('each draw uses 100 points')
  expect(dialog).toHaveTextContent('A ten-draw uses 1,000 points')
  expect(dialog).toHaveTextContent('up to 10 draws per day')
  expect(dialog).toHaveTextContent('if your last 49 draws')
  expect(within(dialog).getByText('0.01%')).toBeVisible()
})

it.each([
  {
    code: 'ERR_NETWORK',
    message: 'Unable to connect. Check your network and try again.',
  },
  {
    code: 'ECONNABORTED',
    message: 'The request timed out. Check the result before retrying.',
  },
  {
    code: 'ETIMEDOUT',
    message: 'The request timed out. Check the result before retrying.',
  },
  {
    status: 503,
    message:
      'Activity service is temporarily unavailable. Please try again later.',
  },
  {
    status: 429,
    message: 'Too many requests. Please wait before trying again.',
  },
])(
  'explains activity transport failure $code $status without marking it rejected',
  async ({ code, status, message }) => {
    const error = {
      isAxiosError: true,
      code,
      message: 'technical detail',
      response: status ? { status, data: '', headers: {} } : undefined,
    }
    vi.spyOn(api, 'get').mockRejectedValue(error)
    vi.spyOn(api, 'post').mockRejectedValue(error)
    await expect(activityGet('/products')).rejects.toThrow(message)
    try {
      await activityPost('/draw', {
        request_key: 'transport-test-key',
        count: 1,
      })
      throw new Error('Expected the request to fail')
    } catch (caught) {
      expect(caught).toBeInstanceOf(Error)
      expect((caught as Error).message).toBe(message)
      expect(caught).not.toHaveProperty('activityRejected')
    }
  }
)

it('retains the failure reason in the shop and recovers with Retry', async () => {
  fixture()
  const get = vi.mocked(api.get).getMockImplementation()
  if (!get) throw new Error('The fixture must provide the API boundary')
  vi.mocked(api.get).mockImplementation(async (url, config) => {
    if (url === '/api/activity/products') {
      return { data: { success: false, message: 'Product is unavailable' } }
    }
    return get(url, config)
  })
  const user = userEvent.setup()
  await user.click(await screen.findByRole('tab', { name: 'Coin shop' }))
  expect(await screen.findByText('Product is unavailable')).toBeVisible()
  vi.mocked(api.get).mockImplementation(get)
  await user.click(screen.getByRole('button', { name: 'Retry' }))
  expect(await screen.findByText('Utopia display')).toBeVisible()
})

it('explains blocked browser storage and sends no draw request', async () => {
  fixture()
  const post = vi.spyOn(api, 'post')
  const notification = vi.spyOn(toast, 'error')
  const user = userEvent.setup()
  await user.click(await screen.findByRole('tab', { name: 'Lucky draw' }))
  vi.stubGlobal('sessionStorage', {
    getItem: sessionStorage.getItem.bind(sessionStorage),
    clear: sessionStorage.clear.bind(sessionStorage),
    setItem: () => {
      throw new DOMException('blocked', 'SecurityError')
    },
  })
  await user.click(screen.getByRole('button', { name: /Single draw/ }))
  await waitFor(() =>
    expect(notification).toHaveBeenCalledWith(
      'Unable to save this operation in your browser. The request was not sent. Allow site storage and try again.'
    )
  )
  expect(post).not.toHaveBeenCalled()
  expect(screen.getByRole('button', { name: /Single draw/ })).toBeEnabled()
})

it('keeps the original key when storage cleanup fails after a successful draw', async () => {
  fixture()
  const draw = { id: 42, prize: 'coins_small', amount: 3, quota: 0 }
  const post = vi
    .spyOn(api, 'post')
    .mockResolvedValue({ data: { success: true, data: [draw] } })
  const storage = sessionStorage
  vi.stubGlobal('sessionStorage', {
    getItem: storage.getItem.bind(storage),
    setItem: storage.setItem.bind(storage),
    clear: storage.clear.bind(storage),
    removeItem: (key: string) => {
      if (key === 'activity-intent-1-draw') {
        throw new DOMException('blocked', 'SecurityError')
      }
      storage.removeItem(key)
    },
  })
  const user = userEvent.setup()
  await user.click(await screen.findByRole('tab', { name: 'Lucky draw' }))
  await user.click(screen.getByRole('button', { name: /Single draw/ }))
  await screen.findByRole('button', { name: 'Recover previous operation' })
  expect(storage.getItem('activity-request-1-draw')).toBe(
    (post.mock.calls[0][1] as { request_key: string }).request_key
  )
  vi.unstubAllGlobals()
  const get = vi.mocked(api.get).getMockImplementation()
  if (!get) throw new Error('The fixture must provide the API boundary')
  vi.mocked(api.get).mockImplementation(async (url, config) => {
    if (url === '/api/activity/result/draw') {
      return { data: { success: true, data: [draw] } }
    }
    return get(url, config)
  })
  await user.click(
    screen.getByRole('button', { name: 'Recover previous operation' })
  )
  expect(await screen.findByRole('status')).toHaveTextContent('+3 Shop coins')
  expect(post).toHaveBeenCalledTimes(1)
})

it('preserves a specific server reason even when its HTTP status is 503', async () => {
  const error = {
    isAxiosError: true,
    response: { status: 503, data: { message_key: 'Activity is paused' } },
  }
  vi.spyOn(api, 'post').mockRejectedValue(error)
  await expect(activityPost('/draw', {})).rejects.toBe(error)
})

it('saves display priority directly in product management and disables invalid values', async () => {
  fixture()
  useAuthStore.getState().auth.setUser({ id: 1, username: 'root', role: 100 })
  const product = {
    id: 7,
    version: 1,
    name: 'Utopia display',
    image: '',
    description: '',
    contact: '',
    price: 50,
    stock: 1,
    limit_per_user: 1,
    valid_days: 30,
    active: true,
    priority: 0,
  }
  const get = vi.mocked(api.get).getMockImplementation()
  if (!get) throw new Error('Missing API fixture')
  vi.mocked(api.get).mockImplementation(async (url, config) => {
    if (url === '/api/activity/admin/products') {
      return { data: { success: true, data: [product] } }
    }
    return get(url, config)
  })
  const post = vi.spyOn(api, 'post').mockImplementation(async (_url, data) => {
    Object.assign(product, data, { version: 2 })
    return { data: { success: true, data: product } }
  })
  const user = userEvent.setup()
  await user.click(
    await screen.findByRole('tab', { name: 'Manage activities' })
  )
  await user.click(await screen.findByRole('tab', { name: 'Products' }))
  const input = await screen.findByRole('spinbutton', {
    name: 'Display priority for Utopia display',
  })
  const row = screen.getByRole('row', { name: /Utopia display/ })
  const save = within(row).getByRole('button', { name: 'Save' })
  expect(save).toBeDisabled()
  await user.clear(input)
  await user.type(input, '-1')
  expect(save).toBeDisabled()
  await user.clear(input)
  await user.type(input, '50')
  await user.click(save)
  await waitFor(() =>
    expect(post).toHaveBeenCalledWith(
      '/api/activity/admin/products',
      expect.objectContaining({
        id: 7,
        priority: 50,
        version: 1,
        price: 50,
        stock: 1,
      })
    )
  )
  await waitFor(() =>
    expect(
      screen.getByRole('spinbutton', {
        name: 'Display priority for Utopia display',
      })
    ).toHaveValue(50)
  )
  await user.click(
    within(screen.getByRole('row', { name: /Utopia display/ })).getByRole(
      'button',
      { name: 'Edit' }
    )
  )
  expect(
    await screen.findByRole('spinbutton', { name: 'Display priority' })
  ).toHaveValue(50)
})
