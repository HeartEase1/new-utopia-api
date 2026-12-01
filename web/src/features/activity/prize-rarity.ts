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
import type { Draw } from './api'

// Reveal order runs from the most common prize to the rarest, so the best
// result of a ten-draw comes last. The server has already decided every prize.
export const PRIZE_RARITY: Record<string, number> = {
  none: 0,
  points50: 1,
  points100: 2,
  coins_small: 3,
  balance01: 4,
  coins_medium: 5,
  points200: 6,
  coins_large: 7,
  balance1: 8,
  balance10: 9,
}

export function celebrationTier(prize: string) {
  if (prize === 'balance10') return 3
  if (prize === 'balance1' || prize === 'coins_large') return 2
  if (prize === 'none') return 0
  return 1
}

export function bestDraw(draws: Draw[]) {
  return draws.reduce<Draw | undefined>(
    (top, draw) =>
      !top || (PRIZE_RARITY[draw.prize] ?? 0) > (PRIZE_RARITY[top.prize] ?? 0)
        ? draw
        : top,
    undefined
  )
}
