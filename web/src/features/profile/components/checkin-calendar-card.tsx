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
import { Link } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'

export function CheckinCalendarCard() {
  const { t } = useTranslation()
  return (
    <Card>
      <CardContent className='space-y-3 p-5'>
        <p className='font-medium'>{t('Seven-day check-in')}</p>
        <p className='text-muted-foreground text-sm'>
          {t('Visit the activity center to collect points and redeem rewards.')}
        </p>
        <Button render={<Link to='/activity' />}>{t('Activity center')}</Button>
      </CardContent>
    </Card>
  )
}
