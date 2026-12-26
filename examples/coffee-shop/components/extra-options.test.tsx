// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { toExtraOptions } from '../flows/shared/format.ts'
import { EXTRAS, type ExtraId } from '../shop/menu.ts'
import { ExtraOptions } from './extra-options.tsx'

function openOptions(props: { selectedIds?: ExtraId[]; disabled?: boolean; position?: number }) {
  const onToggle = vi.fn<(id: ExtraId) => void>()
  const { container } = render(
    <ExtraOptions
      label="Latte Extras"
      options={toExtraOptions(EXTRAS)}
      selectedIds={[]}
      position={0}
      onToggle={onToggle}
      {...props}
    />,
  )
  const marks = [...container.querySelectorAll('path')].map((path) => path.getAttribute('d'))
  return { onToggle, marks }
}

test('each says what it is and costs, and whether it is in', async () => {
  const { onToggle } = openOptions({ selectedIds: ['sugar'] })
  const buttons = screen.getAllByRole('button')
  expect(buttons.map(({ textContent }) => textContent)).toEqual([
    'Honey',
    'Sugar',
    'Vanilla Syrup',
    'Caramel Syrup',
    'Oat Milk+$0.75',
    'Extra Shot+$1.00',
  ])
  expect(buttons.map((button) => button.getAttribute('aria-pressed') === 'true')).toEqual(
    EXTRAS.map(({ id }) => id === 'sugar'),
  )
  await userEvent.click(screen.getByRole('button', { name: 'Extra Shot, $1.00 more' }))
  expect(onToggle.mock.calls).toEqual([['extra-shot']])
})

test('while they are off, the checks stay', async () => {
  const { onToggle, marks } = openOptions({ selectedIds: ['honey', 'oat-milk'], disabled: true })
  expect(marks).toHaveLength(2)
  await userEvent.click(screen.getByRole('button', { name: 'Honey, free' }))
  expect(onToggle).not.toHaveBeenCalled()
})

test('the hand draws no two checks beside or below each other the same way', () => {
  const { marks } = openOptions({ selectedIds: ['honey', 'sugar', 'vanilla'] })
  expect(new Set(marks).size).toBe(3)
  const { marks: nextLine } = openOptions({ selectedIds: ['honey'], position: 1 })
  expect(nextLine[0]).not.toBe(marks[0])
})
