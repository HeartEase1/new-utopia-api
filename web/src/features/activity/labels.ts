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
export const prizeLabels: Record<string, string> = {
  none: 'Better luck next time',
  points50: '50 points',
  points100: '100 points',
  points200: '200 points',
  coins_small: 'Small coin bag',
  coins_medium: 'Medium coin bag',
  coins_large: 'Large coin bag',
  balance01: '0.1 balance reward',
  balance1: '1 balance reward',
  balance10: '10 balance reward',
}
export const sourceLabels: Record<string, string> = {
  checkin: 'Daily check-in',
  recharge: 'Recharge reward',
  recharge_refund: 'Recharge refund',
  draw_cost: 'Draw cost',
  draw_prize: 'Draw prize',
  daily_usage: 'Daily usage reward',
  redemption: 'Product redemption',
  redemption_refund: 'Redemption refund',
}
export const assetLabels: Record<string, string> = {
  points: 'Points',
  coins: 'Shop coins',
}
export const orderLabels: Record<string, string> = {
  pending: 'Awaiting redemption',
  redeemed: 'Redeemed',
  cancelled: 'Cancelled',
  expired: 'Expired',
}
