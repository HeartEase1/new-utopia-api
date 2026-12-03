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
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'

export function ActivityRecovery(props: {
  pending: boolean
  cooldown: number
  busy: boolean
  onRetry: () => void
}) {
  const { t } = useTranslation()
  if (!props.pending && props.cooldown <= 0) return null
  return (
    <div
      role='status'
      className='space-y-2 rounded-lg border border-amber-500/40 p-3 text-sm'
    >
      <p>{t('Resolve the previous operation before starting another.')}</p>
      <p className='text-muted-foreground'>
        {t(
          'Retry uses the original request and will not charge twice. You can also check the history.'
        )}
      </p>
      {props.cooldown > 0 && (
        <p>
          {t('Too many requests. Retry in {{seconds}} seconds.', {
            seconds: props.cooldown,
          })}
        </p>
      )}
      <Button
        variant='outline'
        disabled={props.busy || props.cooldown > 0}
        onClick={props.onRetry}
      >
        {t('Recover previous operation')}
      </Button>
    </div>
  )
}
