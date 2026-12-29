import {
  useFlow,
  useFlowDispatch,
  useFlowProps,
  useFlowState,
  useIntentFlow,
} from '@intentflow/react'
import { useEffect, useRef, type RefObject } from 'react'
import { Button } from '../../../components/button.tsx'
import { CardActions } from '../../../components/card.tsx'
import { ExtraOptions } from '../../../components/extra-options.tsx'
import { ItemChoicePart, ItemChoice as ItemOptions } from '../../../components/item-choice.tsx'
import { MenuItems } from '../../../components/menu-items.tsx'
import { Notice } from '../../../components/notice.tsx'
import { OptionStrip } from '../../../components/option-strip.tsx'
import { OrderedLines } from '../../../components/ordered-lines.tsx'
import { CATEGORIES, type ItemId, type MenuItem } from '../../../shop/menu.ts'
import { formatMoney } from '../../../shop/money.ts'
import {
  amountOf,
  draftLine,
  MAXIMUM_QUANTITY,
  roomFor,
  type ItemChoice,
} from '../../../shop/order.ts'
import { FlowFrame } from '../../shared/flow-frame.tsx'
import {
  categoryNames,
  extrasText,
  itemText,
  priceRange,
  sizeNames,
  toExtraOptions,
} from '../../shared/format.ts'
import { useFollowUp } from '../../shared/use-follow-up.ts'
import type { BrowseMenuFlow } from './definition.ts'

/** The list of the menu, or the one item of it that was chosen */
export function BrowseMenu() {
  const { items, isForOrder } = useFlowProps<BrowseMenuFlow>()
  const { choice } = useFlowState<BrowseMenuFlow>().context
  const item = items.find(({ id }) => id === choice?.itemId)
  const cardRef = useFocusOnChange(item?.id)
  // One card for both: when the whole card is replaced, Safari scrolls the conversation to its top
  return (
    <FlowFrame
      ref={cardRef}
      title={isForOrder ? 'Add an Item' : 'Menu'}
      printed={choice && item ? <ChosenItem choice={choice} item={item} /> : <Categories />}
    >
      {choice && item ? <TakeItem choice={choice} /> : <ItemList />}
    </FlowFrame>
  )
}

/** Moves focus into the item once it is chosen, and back to its Choose button afterwards */
function useFocusOnChange(itemId: ItemId | undefined): RefObject<HTMLDivElement | null> {
  const cardRef = useRef<HTMLDivElement>(null)
  const lastItemId = useRef(itemId)
  useEffect(() => {
    const left = lastItemId.current
    lastItemId.current = itemId
    // Only when it was on a button that is gone. A page that is not in use, such as an MCP view, takes none
    if (itemId === left || document.activeElement !== document.body || !document.hasFocus()) return
    const card = cardRef.current
    const target = card?.querySelector<HTMLElement>(itemId ? 'h3' : `[data-item="${left}"] button`)
    // Safari would put it in the middle, with the button of the item out of sight on a phone
    target?.focus({ preventScroll: true })
    if (itemId) {
      card?.scrollIntoView()
      // Where the card is higher than the page, its title gives way to its button, and the button to the item
      card?.querySelector('.card-actions')?.scrollIntoView({ block: 'nearest' })
    }
    target?.scrollIntoView({ block: 'nearest' })
  }, [itemId])
  return cardRef
}

function Categories() {
  const { category } = useFlowState<BrowseMenuFlow>().context
  const dispatch = useFlowDispatch<BrowseMenuFlow>()
  return (
    <OptionStrip
      label="Category"
      options={CATEGORIES.map((id) => ({ id, label: categoryNames[id] }))}
      selectedId={category}
      onSelect={(selected) => void dispatch({ type: 'SELECT_CATEGORY', category: selected })}
    />
  )
}

function ItemList() {
  const { items } = useFlowProps<BrowseMenuFlow>()
  const { category } = useFlowState<BrowseMenuFlow>().context
  const dispatch = useFlowDispatch<BrowseMenuFlow>()
  return (
    <MenuItems
      label={categoryNames[category]}
      items={items
        .filter((item) => item.category === category)
        .map((item) => ({ ...item, price: priceRange(item) }))}
      onChoose={(itemId) => void dispatch({ type: 'SELECT_ITEM', itemId })}
    />
  )
}

interface ChosenItemProps {
  choice: ItemChoice
  item: MenuItem
}

const amountText = ({ itemId, size, quantity, extras }: ItemChoice) =>
  formatMoney(amountOf(draftLine(itemId, size, quantity, extras)))

/** With its size, extras and quantity still open, then as it was taken */
function ChosenItem({ choice, item }: ChosenItemProps) {
  const { name, description, sizes } = item
  const { size, quantity } = choice
  const { isForOrder, ordered } = useFlowProps<BrowseMenuFlow>()
  const isTaken = useFlowState<BrowseMenuFlow>().matches('selected')
  const dispatch = useFlowDispatch<BrowseMenuFlow>()
  const [onlySize, ...otherSizes] = sizes

  if (isTaken && !isForOrder) {
    const line = {
      quantity,
      description: itemText({ name, size }),
      note: extrasText(choice.extras),
      amount: amountText(choice),
    }
    return <OrderedLines lines={[line]} />
  }
  return (
    <ItemOptions
      name={name}
      description={description}
      price={otherSizes.length === 0 && onlySize ? formatMoney(onlySize.price) : undefined}
      quantity={quantity}
      maximumQuantity={Math.max(1, roomFor(ordered, choice))}
      disabled={isTaken}
      onQuantityChange={(next) => void dispatch({ type: 'CHANGE_QUANTITY', quantity: next })}
    >
      {otherSizes.length > 0 && (
        <OptionStrip
          label={`${name} Size`}
          options={sizes.map((option) => ({
            id: option.size,
            label: sizeNames[option.size],
            note: formatMoney(option.price),
            accessibilityLabel: `${sizeNames[option.size]} ${name}, ${formatMoney(option.price)}`,
          }))}
          selectedId={size}
          position={1}
          disabled={isTaken}
          onSelect={(selected) => void dispatch({ type: 'CHANGE_SIZE', size: selected })}
        />
      )}
      {item.extras.length > 0 && (
        <ItemChoicePart title="Extras">
          <ExtraOptions
            label={`${name} Extras`}
            options={toExtraOptions(item.extras)}
            selectedIds={choice.extras}
            position={0}
            disabled={isTaken}
            onToggle={(extra) =>
              void dispatch({
                type: choice.extras.includes(extra) ? 'REMOVE_EXTRA' : 'ADD_EXTRA',
                extra,
              })
            }
          />
        </ItemChoicePart>
      )}
    </ItemOptions>
  )
}

/** The button that takes the item, with its price, and the way back */
function TakeItem({ choice }: Pick<ChosenItemProps, 'choice'>) {
  const { isForOrder, ordered } = useFlowProps<BrowseMenuFlow>()
  const isTaken = useFlowState<BrowseMenuFlow>().matches('selected')
  const dispatch = useFlowDispatch<BrowseMenuFlow>()
  const { instanceId } = useFlow()
  const { messages, status } = useIntentFlow()
  const order = useFollowUp()
  const isPressed = useRef(false)
  const leadsOn = useRef(!isTaken)
  const canOrder = isTaken && !isForOrder && order.label !== undefined

  // One press takes the item and orders it, and so does "order it" in the chat. That moves the menu below the
  // message. A model goes on by itself, so there is more below it then
  useEffect(() => {
    if (!canOrder || !leadsOn.current || (!isPressed.current && status !== 'idle')) return
    leadsOn.current = false
    const [last, before] = messages.toReversed()
    const isLast = last?.role === 'flow' && last.instanceId === instanceId
    if (isPressed.current || (isLast && before?.role === 'user')) void order.open()
  })

  async function confirm() {
    isPressed.current = true
    const isAccepted = await dispatch('CONFIRM')
    if (!isAccepted) isPressed.current = false
  }

  const room = roomFor(ordered, choice)
  return (
    <>
      {room < MAXIMUM_QUANTITY && choice.quantity >= room && (
        <Notice>
          {`We make at most ${MAXIMUM_QUANTITY} of one item at a time, and your order has ${MAXIMUM_QUANTITY - room}.`}
        </Notice>
      )}
      <CardActions>
        {/* One button through both states, so keyboard focus stays on it */}
        <Button
          icon={isTaken ? undefined : 'box'}
          busy={isTaken && (isForOrder || order.isOpening)}
          disabled={room === 0}
          onClick={() => void (canOrder ? order.open() : confirm())}
        >
          {isForOrder ? 'Add Item' : 'Order This'}: {amountText(choice)}
        </Button>
        {(isForOrder || !isTaken) && (
          <Button variant="link" disabled={isTaken} onClick={() => void dispatch('BACK_TO_MENU')}>
            Back to Menu
          </Button>
        )}
      </CardActions>
    </>
  )
}
