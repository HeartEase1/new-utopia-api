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
import { api } from '@/lib/api'
import { requireServerSuccess } from '@/lib/server-error-message'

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
  account: ActivityAccount
  config: ActivityConfig
  prizes: Prize[]
  date: string
  checked_in_today: boolean
  checkin_claimed: number
  rules: ActivityRules
}
export type Product = {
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
  const response = await api.get<Response<T>>(`/api/activity${path}`, {
    params,
  })
  return requireServerSuccess(response.data).data
}

export async function activityPost<T>(
  path: string,
  data: unknown,
  method: 'post' | 'put' = 'post'
) {
  const response = await api[method]<Response<T>>(`/api/activity${path}`, data)
  try {
    return requireServerSuccess(response.data).data
  } catch (error) {
    if (error instanceof Error && !response.data.uncertain) {
      Object.assign(error, { activityRejected: true })
    }
    throw error
  }
}

// Retain the key across timeouts and reloads until a committed response arrives.
// It identifies a purchase, and contains no credentials or redemption code.
export function activityRequestKey(userId: number, operation: string) {
  const storageKey = `activity-request-${userId}-${operation}`
  let key = sessionStorage.getItem(storageKey)
  if (!key) {
    key = crypto.randomUUID()
    sessionStorage.setItem(storageKey, key)
  }
  return { key, complete: () => sessionStorage.removeItem(storageKey) }
}
