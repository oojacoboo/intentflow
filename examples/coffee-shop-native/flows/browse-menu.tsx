import type { BrowseMenuFlow } from '@intentflow/coffee-shop/flows/menu/browse/definition.ts'
import {
  categoryNames,
  extrasText,
  itemText,
  priceRange,
  sizeNames,
  toExtraOptions,
} from '@intentflow/coffee-shop/flows/shared/format.ts'
import { useFollowUp } from '@intentflow/coffee-shop/flows/shared/use-follow-up.ts'
import { CATEGORIES, type ItemId, type MenuItem } from '@intentflow/coffee-shop/shop/menu.ts'
import { formatMoney } from '@intentflow/coffee-shop/shop/money.ts'
import {
  amountOf,
  draftLine,
  MAXIMUM_QUANTITY,
  roomFor,
  type ItemChoice as Choice,
} from '@intentflow/coffee-shop/shop/order.ts'
import {
  useFlow,
  useFlowDispatch,
  useFlowProps,
  useFlowState,
  useIntentFlow,
} from '@intentflow/react'
import { useContext, useEffect, useRef, type Ref } from 'react'
import type { HostInstance } from 'react-native'
import { moveScreenReaderTo } from '../components/accessibility.ts'
import { Button } from '../components/button.tsx'
import { CardActions } from '../components/card.tsx'
import { ExtraOptions } from '../components/extra-options.tsx'
import { ItemChoice, ItemChoicePart } from '../components/item-choice.tsx'
import { MenuItems } from '../components/menu-items.tsx'
import { Notice } from '../components/notice.tsx'
import { OptionStrip } from '../components/option-strip.tsx'
import { OrderedLines } from '../components/ordered-lines.tsx'
import { FlowFrame } from './shared/flow-frame.tsx'
import { ShowTopContext } from './shared/show-top.ts'

/** The list of the menu, or the one item of it that was chosen */
export function BrowseMenu() {
  const { items, isForOrder } = useFlowProps<BrowseMenuFlow>()
  const { choice } = useFlowState<BrowseMenuFlow>().context
  const item = items.find(({ id }) => id === choice?.itemId)
  const { titleRef, nameRef } = useFocusOnChange(item?.id)
  return (
    <FlowFrame
      titleRef={titleRef}
      title={isForOrder ? 'Add an Item' : 'Menu'}
      printed={
        choice && item ? (
          <ChosenItem nameRef={nameRef} choice={choice} item={item} />
        ) : (
          <Categories />
        )
      }
    >
      {choice && item ? <TakeItem choice={choice} /> : <ItemList />}
    </FlowFrame>
  )
}

/**
 * Shows the item from its top once it is chosen, and the list afterwards
 *
 * The button that was pressed is gone with the list, and the screen reader would start anywhere.
 */
function useFocusOnChange(itemId: ItemId | undefined) {
  const titleRef = useRef<HostInstance>(null)
  const nameRef = useRef<HostInstance>(null)
  const lastItemId = useRef(itemId)
  const showTop = useContext(ShowTopContext)
  useEffect(() => {
    if (itemId === lastItemId.current) return
    lastItemId.current = itemId
    showTop()
    moveScreenReaderTo(nameRef.current ?? titleRef.current)
  }, [itemId, showTop])
  return { titleRef, nameRef }
}

function Categories() {
  const { category } = useFlowState<BrowseMenuFlow>().context
  const dispatch = useFlowDispatch<BrowseMenuFlow>()
  return (
    <OptionStrip
      options={CATEGORIES.map((id) => ({
        id,
        label: categoryNames[id],
        accessibilityLabel: `${categoryNames[id]}, Category`,
      }))}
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
      items={items
        .filter((item) => item.category === category)
        .map((item) => ({ ...item, price: priceRange(item) }))}
      onChoose={(itemId) => void dispatch({ type: 'SELECT_ITEM', itemId })}
    />
  )
}

interface ChosenItemProps {
  choice: Choice
  item: MenuItem
}

const amountText = ({ itemId, size, quantity, extras }: Choice) =>
  formatMoney(amountOf(draftLine(itemId, size, quantity, extras)))

/** With its size, extras and quantity still open, then as it was taken */
function ChosenItem({ nameRef, choice, item }: ChosenItemProps & { nameRef: Ref<HostInstance> }) {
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
    <ItemChoice
      nameRef={nameRef}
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
    </ItemChoice>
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
        <Button
          icon={isTaken ? undefined : 'box'}
          busy={isTaken && (isForOrder || order.isOpening)}
          disabled={room === 0}
          onPress={() => void (canOrder ? order.open() : confirm())}
        >
          {`${isForOrder ? 'Add Item' : 'Order This'}: ${amountText(choice)}`}
        </Button>
        {(isForOrder || !isTaken) && (
          <Button variant="link" disabled={isTaken} onPress={() => void dispatch('BACK_TO_MENU')}>
            Back to Menu
          </Button>
        )}
      </CardActions>
    </>
  )
}
