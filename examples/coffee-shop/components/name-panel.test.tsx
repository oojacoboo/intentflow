// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { NamePanel } from './name-panel.tsx'

test('the name and the pickup time belong to their printed labels', () => {
  // Some browsers put a narrow no-break space before the half of the day
  render(<NamePanel name="Alex" pickup={'8:40\u202fAM'} />)
  expect(screen.getAllByRole('term').map(({ textContent }) => textContent)).toEqual([
    'Name',
    'Pickup',
  ])
  expect(screen.getAllByRole('definition').map(({ textContent }) => textContent)).toEqual([
    'Alex',
    '8:40 AM',
  ])
})
