// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react'
import { expect, test } from 'vitest'
import { StatusStrip } from './status-strip.tsx'

test('says in words how far each step is', () => {
  render(
    <StatusStrip
      steps={[
        { name: 'Received', progress: 'done' },
        { name: 'Preparing', progress: 'now', isCurrent: true },
        { name: 'Ready', progress: 'later' },
      ]}
    />,
  )
  const [received, preparing, ready] = within(
    screen.getByRole('list', { name: 'Progress' }),
  ).getAllByRole('listitem')
  expect(within(received!).getByText('Done')).toBeDefined()
  expect(within(preparing!).getByText('Now')).toBeDefined()
  expect(preparing!.getAttribute('aria-current')).toBe('step')
  expect(ready!.textContent).toBe('Ready')
})
