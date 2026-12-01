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
import type { Draw, Prize } from './api'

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

// Rare prizes are the only ones filled with gold, so the eye finds the jackpot
// at once while everything else stays quiet against the console background.
export const JACKPOTS = new Set(['balance1', 'balance10', 'coins_large'])

// Sector order is decoration only: the server rolls by weight and the pointer is
// then turned onto the winning sector, so rearranging the face changes nothing
// about the odds. Jackpots are spread evenly around the ring and the common
// prizes fill the gaps, the way real prize wheels are drawn: a gold sector with
// cheap ones beside it, never two gold sectors touching.
export function layoutPrizes(prizes: Prize[]) {
  const count = prizes.length
  const jackpots = prizes.filter((prize) => JACKPOTS.has(prize.key))
  const rest = prizes.filter((prize) => !JACKPOTS.has(prize.key))
  if (count < 5 || jackpots.length === 0 || rest.length === 0) return prizes
  const slots: (Prize | undefined)[] = Array.from({ length: count })
  jackpots.forEach((prize, index) => {
    slots[Math.round((index * count) / jackpots.length) % count] = prize
  })
  let cursor = 0
  for (let index = 0; index < count; index++) {
    if (slots[index]) continue
    slots[index] = rest[cursor % rest.length]
    cursor++
  }
  return slots.map((prize, index) => prize ?? prizes[index])
}
