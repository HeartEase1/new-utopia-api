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
import { isAxiosError } from 'axios'
import { nanoid } from 'nanoid'

import { api } from '@/lib/api'
import {
  createServerError,
  getServerMessage,
  requireServerSuccess,
} from '@/lib/server-error-message'

// Keep structured server reasons and original causes (status/Retry-After).
// Only replace transport/browser diagnostics that users cannot act on.
export function activityError(error: unknown): unknown {
  let key: string | undefined
  if (
    error instanceof DOMException &&
    ['SecurityError', 'QuotaExceededError'].includes(error.name)
  ) {
    key =
      'Browser storage is unavailable. Allow site storage and check your activity history before retrying.'
  } else if (isAxiosError(error) && !getServerMessage(error.response?.data)) {
    if (
      error.code === 'ECONNABORTED' ||
      error.code === 'ETIMEDOUT' ||
      error.response?.status === 504
    ) {
      key = 'The request timed out. Check the result before retrying.'
    } else if (error.response?.status === 429) {
      key = 'Too many requests. Please wait before trying again.'
    } else if (error.response && error.response.status >= 500) {
      key =
        'Activity service is temporarily unavailable. Please try again later.'
    } else if (!error.response && error.code === 'ERR_NETWORK') {
      key = 'Unable to connect. Check your network and try again.'
    }
  }
  return key ? createServerError({ message_key: key, cause: error }) : error
}

export type ActivityConfig = {
  id: number
  enabled: boolean
  draw_enabled: boolean
  shop_enabled: boolean
  checkin_paused?: boolean
  budget_balance?: number
  budget_points?: number
  budget_coins?: number
  enabled_at: number
  quota_per_balance: number
  version: number
  weights: string
  contact: string
}
export type ActivityRules = {
  checkin_cycle: number
  checkin_min: number
  checkin_max: number
  checkin_bonus_min: number
  checkin_bonus_max: number
  draw_cost: number
  draw_limit: number
  batch_size: number
  pity_after: number
  points_per_cny: number
  eligibility_cents: number
}
export type ActivityAccount = {
  checkin_reward?: number
  user_id: number
  points: number
  coins: number
  last_checkin: string
  streak: number
  draw_count: number
  pity: number
  eligible: boolean
  eligibility_date: string
  eligibility_cents?: number | null
}
export type Prize = {
  key: string
  asset: string
  min: number
  max: number
  weight: number
}
export type ActivityStatus = {
  group_allowed: boolean
  account: ActivityAccount
  config: ActivityConfig
  prizes: Prize[]
  date: string
  checked_in_today: boolean
  checkin_claimed: number
  rules: ActivityRules
}
export type Product = {
  priority: number
  id: number
  name: string
  image: string
  description: string
  contact: string
  price: number
  stock: number
  limit_per_user: number
  valid_days: number
  active: boolean
  version: number
}
export type Order = {
  id: number
  user_id: number
  name: string
  description: string
  contact: string
  price: number
  status: string
  code?: string
  expires_at: number
  created_at: number
  operator_id: number
  closed_at: number
}
export type Entry = {
  id: number
  user_id: number
  asset: string
  delta: number
  balance: number
  source: string
  reference: string
  created_at: number
}
export type Draw = {
  id: number
  user_id: number
  prize: string
  amount: number
  quota: number
  guaranteed: boolean
  pool_version: number
  created_at: number
}
// Public feed rows are already masked on the server and carry no user ID.
export type Winner = {
  id: number
  name: string
  prize: string
  amount: number
  quota: number
}
export type Winners = {
  winners: Winner[]
  balance_count: number
}
export type Usage = {
  id: number
  user_id: number
  date: string
  quota: number
  coins: number
  updated_at: number
}
type Response<T> = {
  success: boolean
  data: T
  message?: string
  uncertain?: boolean
}

export async function activityGet<T>(
  path: string,
  params?: Record<string, string | number>
) {
  try {
    const response = await api.get<Response<T>>(`/api/activity${path}`, {
      params,
    })
    return requireServerSuccess(response.data).data
  } catch (error) {
    throw activityError(error)
  }
}

export async function activityPost<T>(
  path: string,
  data: unknown,
  method: 'post' | 'put' = 'post'
) {
  try {
    const response = await api[method]<Response<T>>(
      `/api/activity${path}`,
      data
    )
    try {
      return requireServerSuccess(response.data).data
    } catch (error) {
      if (error instanceof Error && !response.data.uncertain) {
        Object.assign(error, { activityRejected: true })
      }
      throw error
    }
  } catch (error) {
    throw activityError(error)
  }
}

// Retain the key across timeouts and reloads until a committed response arrives.
// It identifies a purchase, and contains no credentials or redemption code.
export function activityRequestKey(userId: number, operation: string) {
  const storageKey = `activity-request-${userId}-${operation}`
  let key = sessionStorage.getItem(storageKey)
  if (!key) {
    // nanoid uses getRandomValues, which also works on HTTP test origins
    // and browsers that do not expose the secure-context-only randomUUID.
    key = nanoid()
    sessionStorage.setItem(storageKey, key)
  }
  return { key, complete: () => sessionStorage.removeItem(storageKey) }
}
