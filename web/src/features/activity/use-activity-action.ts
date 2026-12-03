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
import { useMutation } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { handleServerError } from '@/lib/handle-server-error'
import {
  createServerError,
  getServerErrorSources,
  getServerErrorStatus,
} from '@/lib/server-error-message'

import {
  activityError,
  activityGet,
  activityPost,
  activityRequestKey,
} from './api'

// Save the original intent as well as its idempotency key: changing from a
// ten-draw to a single draw after a lost response must not create a new purchase.
export function useActivityAction<
  P extends Record<string, number>,
  R,
>(options: {
  userId: number
  operation: string
  path: string
  onSuccess: (result: R) => Promise<unknown> | void
  onError?: () => void
}) {
  const { t } = useTranslation()
  const storageKey = `activity-intent-${options.userId}-${options.operation}`
  const [pending, setPending] = useState<P | null>(() => {
    try {
      return JSON.parse(
        sessionStorage.getItem(storageKey) ?? 'null'
      ) as P | null
    } catch {
      return null
    }
  })
  const locked = useRef(false)
  const recovering = useRef(false)
  const [retryAt, setRetryAt] = useState(0)
  const [now, setNow] = useState(Date.now())
  const cooldown = Math.max(0, Math.ceil((retryAt - now) / 1000))
  useEffect(() => {
    if (retryAt <= Date.now()) return
    const timer = window.setInterval(() => {
      setNow(Date.now())
      if (Date.now() >= retryAt) window.clearInterval(timer)
    }, 1000)
    return () => window.clearInterval(timer)
  }, [retryAt])
  const mutation = useMutation({
    mutationFn: async (payload: P) => {
      const keyName = `activity-request-${options.userId}-${options.operation}`
      const legacyKeyName = `activity-request-${options.userId}-redeem-${payload.product_id}`
      if (options.operation === 'redeem' && !sessionStorage.getItem(keyName)) {
        const legacyKey = sessionStorage.getItem(legacyKeyName)
        if (legacyKey) sessionStorage.setItem(keyName, legacyKey)
      }
      const existing = sessionStorage.getItem(keyName)
      const request = activityRequestKey(options.userId, options.operation)
      const recovered = existing
        ? await activityGet<R | null>(`/result/${options.operation}`, {
            request_key: request.key,
          })
        : null
      const result =
        recovered ??
        (await activityPost<R>(options.path, {
          ...payload,
          request_key: request.key,
        }))
      if (options.operation === 'redeem') {
        sessionStorage.removeItem(legacyKeyName)
      }
      sessionStorage.removeItem(storageKey)
      // Keep the request key until every other cleanup succeeds, so a storage
      // failure after a committed response can still recover the same result.
      request.complete()
      setPending(null)
      return result
    },
    onSuccess: options.onSuccess,
    onError: (error) => {
      if ('activityRejected' in error && !recovering.current) {
        try {
          sessionStorage.removeItem(storageKey)
          sessionStorage.removeItem(
            `activity-request-${options.userId}-${options.operation}`
          )
          setPending(null)
        } catch (storageError) {
          handleServerError(activityError(storageError))
        }
      }
      if (getServerErrorStatus(error) === 429) {
        const response = getServerErrorSources(error).find(
          (source) => source.response
        )?.response as { headers?: Record<string, unknown> } | undefined
        const raw = response?.headers?.['retry-after']
        let delay = Number(raw)
        if (!Number.isFinite(delay)) {
          delay = (Date.parse(String(raw)) - Date.now()) / 1000
        }
        if (!Number.isFinite(delay) || delay <= 0) delay = 60
        setNow(Date.now())
        setRetryAt(Date.now() + Math.min(delay, 86400) * 1000)
      } else {
        handleServerError(activityError(error))
      }
      options.onError?.()
    },
    onSettled: () => {
      locked.current = false
    },
    retry: false,
  })
  const run = (payload: P) => {
    if (locked.current || Date.now() < retryAt) return false
    locked.current = true
    recovering.current = pending !== null
    const intent = pending ?? payload
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(intent))
      setPending(intent)
      mutation.mutate(intent)
      return true
    } catch (error) {
      locked.current = false
      handleServerError(
        createServerError({
          message: t(
            'Unable to save this operation in your browser. The request was not sent. Allow site storage and try again.'
          ),
          cause: error,
        })
      )
      return false
    }
  }
  return { run, pending, cooldown, isPending: mutation.isPending }
}
