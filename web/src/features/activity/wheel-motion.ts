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

// All angles are clockwise degrees and all times are milliseconds. The motion
// depends only on geometry, never on the value of a neighbouring prize.
export function createWheelLanding(
  from: number,
  index: number,
  count: number,
  incomingSpeed: number,
  turns: number
) {
  const sectors = Math.max(1, count)
  const step = 360 / sectors
  const speed = Math.min(1150, Math.max(700, incomingSpeed)) / 1000
  const slowDuration = 2600
  const transitionDuration = 650
  const slowDistance = Math.min(3, sectors) * step
  // Cubic ease-out starts at this velocity and ends at zero.
  const slowSpeed = (3 * slowDistance) / slowDuration
  const transitionDistance = (transitionDuration * (speed + slowSpeed)) / 2
  const targetAngle = (((-index * step) % 360) + 360) % 360
  const delta = (((targetAngle - from) % 360) + 360) % 360
  let distance = Math.max(0, Math.ceil(turns)) * 360 + delta
  const minimumDistance = speed * 650 + transitionDistance + slowDistance
  if (distance < minimumDistance) {
    distance += Math.ceil((minimumDistance - distance) / 360) * 360
  }
  const cruiseDistance = distance - transitionDistance - slowDistance
  const cruiseDuration = cruiseDistance / speed
  const slowStart = cruiseDuration + transitionDuration
  const duration = slowStart + slowDuration
  const target = from + distance

  const angleAt = (elapsed: number): number => {
    if (elapsed <= 0) return from
    if (elapsed >= duration) return target
    if (elapsed <= cruiseDuration) return from + elapsed * speed
    if (elapsed < slowStart) {
      const u = (elapsed - cruiseDuration) / transitionDuration
      // Integral of a smoothstep velocity change; velocity is continuous at
      // both joins, so there is no pause or sudden acceleration before landing.
      return (
        from +
        cruiseDistance +
        transitionDuration *
          (speed * u + (slowSpeed - speed) * (u ** 3 - 0.5 * u ** 4))
      )
    }
    const u = (elapsed - slowStart) / slowDuration
    return target - slowDistance * (1 - u) ** 3
  }

  return { target, duration, angleAt }
}
