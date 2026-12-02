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
import { describe, expect, it } from 'vitest'

import { createWheelLanding } from '../wheel-motion'

describe('wheel landing', () => {
  it.each([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])(
    'stops at prize %i from a partially completed rotation, including fractional requested turns',
    (index) => {
      const motion = createWheelLanding(1487, index, 10, 1150, 1.5)
      expect(motion.angleAt(0)).toBe(1487)
      expect(motion.target).toBeGreaterThan(1487)
      expect((motion.target + index * 36) % 360).toBeCloseTo(0)
      expect(motion.angleAt(motion.duration)).toBe(motion.target)
      expect(motion.angleAt(motion.duration + 1000)).toBe(motion.target)
    }
  )

  it('spends the last 2.6 seconds crossing three sectors with steadily decreasing speed', () => {
    const motion = createWheelLanding(47, 4, 10, 1150, 2)
    const slowStart = motion.duration - 2600
    expect(motion.target - motion.angleAt(slowStart)).toBeCloseTo(108)
    const positions = [0, 650, 1300, 1950, 2600].map((ms) =>
      motion.angleAt(slowStart + ms)
    )
    const distances = positions.slice(1).map((angle, i) => angle - positions[i])
    expect(distances[0]).toBeGreaterThan(distances[1])
    expect(distances[1]).toBeGreaterThan(distances[2])
    expect(distances[2]).toBeGreaterThan(distances[3])
    expect(distances[3]).toBeGreaterThan(0)
    expect(motion.angleAt(200) - motion.angleAt(100)).toBeCloseTo(115)
    expect(motion.target - motion.angleAt(motion.duration - 16)).toBeLessThan(
      0.001
    )
    // No sudden velocity change when the final three-sector slowdown starts.
    const before = motion.angleAt(slowStart) - motion.angleAt(slowStart - 1)
    const after = motion.angleAt(slowStart + 1) - motion.angleAt(slowStart)
    expect(before).toBeCloseTo(after, 3)
  })

  it('lands correctly when the pool contains only one prize', () => {
    const motion = createWheelLanding(90, 0, 1, 700, 1)
    expect(motion.target % 360).toBe(0)
    expect(motion.angleAt(motion.duration)).toBe(motion.target)
  })
})
