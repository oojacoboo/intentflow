import { useFlow, useFlowDispatch, useFlowProps, useFlowState } from '@intentflow/react'
import { useRef } from 'react'
import { Button } from '../../../components/button.tsx'
import { CardActions } from '../../../components/card.tsx'
import { ExtraOptions } from '../../../components/extra-options.tsx'
import { ExtrasBar } from '../../../components/extras-bar.tsx'
import { NamePanel } from '../../../components/name-panel.tsx'
import { Notice } from '../../../components/notice.tsx'
import { OptionStrip } from '../../../components/option-strip.tsx'
import { OrderLine, OrderLineList } from '../../../components/order-line.tsx'
import { OrderedLines } from '../../../components/ordered-lines.tsx'
import { PaymentOptions } from '../../../components/payment-options.tsx'
import { Problem } from '../../../components/problem.tsx'
import { Total } from '../../../components/total.tsx'
import { findMenuItem } from '../../../shop/menu.ts'
import { formatMoney } from '../../../shop/money.ts'
import { amountOf, MAXIMUM_QUANTITY, totalOf, type DraftLine } from '../../../shop/order.ts'
import { FlowFrame } from '../../shared/flow-frame.tsx'
import { useFollowUp } from '../../shared/use-follow-up.ts'
import {
  extrasText,
  itemText,
  placedTitle,
  refundText,
  sizeNames,
  timeText,
  toExtraOptions,
} from '../../shared/format.ts'
import { useOpenExtras } from '../../shared/use-open-extras.ts'
import type { PlaceOrderFlow } from './definition.ts'

export function PlaceOrder() {
  const { paymentMethods, pickupPlace, order } = useFlowProps<PlaceOrderFlow>()
  const { context, matches, can, hasTag } = useFlowState<PlaceOrderFlow>()
  const dispatch = useFlowDispatch<PlaceOrderFlow>()
  const { dismiss } = useFlow()
  const tracking = useFollowUp()
  const { lines, receipt, failure } = context
  const isPaying = hasTag('busy')
  // Covered by the menu on the web, and out of sight in an MCP host
  const isChoosing = matches('choosingItem')
  const isFailed = matches('failed')
  const isDone = matches('confirmed')
  const isCancelled = isDone && order?.status === 'cancelled'
  const isEmpty = lines.length === 0
  const total = formatMoney(receipt?.total ?? totalOf(lines))

  const [label, press] = isDone
    ? [tracking.label ?? 'Track Order', tracking.open]
    : isFailed
      ? [`Try Again: ${total}`, () => dispatch('RETRY')]
      : [`Place Order: ${total}`, () => dispatch('CONFIRM')]
  const discard = (
    <Button variant="ghost" disabled={isPaying} onClick={() => void dismiss()}>
      Discard
    </Button>
  )

  return (
    <FlowFrame
      title={receipt ? placedTitle(receipt.orderId, order) : 'Your Order'}
      // The tracker or the dialog says it
      isSilent={isCancelled}
      printed={
        <>
          <Items />
          {isEmpty && discard}
        </>
      }
    >
      {!isEmpty && !isDone && (
        <PaymentOptions
          options={paymentMethods}
          selectedId={context.paymentMethodId}
          declinedId={isFailed ? context.failedPaymentMethodId : null}
          disabled={!can('SELECT_PAYMENT')}
          onSelect={(id) => void dispatch({ type: 'SELECT_PAYMENT', id })}
        />
      )}
      {isFailed && failure && <Problem>{failure}</Problem>}
      {!isEmpty && !isDone && <p>Pickup at {pickupPlace}.</p>}
      {!isEmpty && <Total amount={total} />}
      {!isEmpty && !isCancelled && (
        <CardActions>
          {/* One button through every state, so keyboard focus stays on it while the payment runs */}
          <Button
            icon={isDone ? undefined : 'box'}
            busy={isPaying || (isDone && tracking.isOpening)}
            disabled={isChoosing}
            onClick={() => void press()}
          >
            {isPaying ? 'Placing Order' : label}
          </Button>
          {!isDone && discard}
        </CardActions>
      )}
    </FlowFrame>
  )
}

/** What is ordered, open to changes until the first payment has been tried */
function Items() {
  const { context, matches, hasTag } = useFlowState<PlaceOrderFlow>()
  const dispatch = useFlowDispatch<PlaceOrderFlow>()
  const { lines, receipt, failure, notice } = context
  const addItemRef = useRef<HTMLButtonElement>(null)
  /** The one line whose extras are open */
  const [openExtras, setOpenExtras] = useOpenExtras(lines)
  const isEditable = matches('reviewing')
  const isChoosing = matches('choosingItem')
  // Nothing moves under the finger while the first payment runs
  const isOpen = isEditable || isChoosing || (hasTag('busy') && failure === null)

  if (receipt) return <Receipt {...receipt} />
  if (!isOpen) {
    return (
      <OrderedLines
        lines={lines.map((line) => ({
          quantity: line.quantity,
          description: itemText(line),
          note: extrasText(line.extras.map(({ id }) => id)),
          amount: formatMoney(amountOf(line)),
        }))}
      />
    )
  }
  return (
    <>
      {notice && <Notice>{notice}</Notice>}
      {lines.length === 0 ? (
        <p>Nothing here yet. Add something from the menu.</p>
      ) : (
        <OrderLineList>
          {lines.map((line, position) => (
            // oxlint-disable-next-line react/no-array-index-key -- a line has no id, and events name it by its position
            <EditableLine
              key={position}
              line={line}
              position={position}
              disabled={!isEditable}
              isShowingExtras={openExtras === position}
              onShowExtras={(isShown) => setOpenExtras(isShown ? position : null)}
              onRemove={() => {
                // The button of the last line goes with it, so focus moves on to what comes after
                if (position === lines.length - 1) addItemRef.current?.focus()
                void dispatch({ type: 'REMOVE_ITEM', item: line.itemId, index: position })
              }}
            />
          ))}
        </OrderLineList>
      )}
      <Button
        ref={addItemRef}
        variant="secondary"
        icon="plus"
        // It gets focus back when the menu closes
        disabled={!isEditable && !isChoosing}
        onClick={() => {
          if (!isChoosing) void dispatch('ADD_ITEM')
        }}
      >
        Add Item
      </Button>
    </>
  )
}

type ReceiptProps = NonNullable<
  ReturnType<typeof useFlowState<PlaceOrderFlow>>['context']['receipt']
>

/** What the shop took, which can be another order than the one on the card when the first answer was lost */
function Receipt({ customerFirstName, readyAt, lines, paidWith, notice }: ReceiptProps) {
  const { pickupPlace, order } = useFlowProps<PlaceOrderFlow>()
  const isCancelled = order?.status === 'cancelled'
  const pickup = timeText(readyAt)
  return (
    <>
      <NamePanel name={customerFirstName} pickup={pickup} struck={isCancelled} />
      <p>
        {isCancelled
          ? refundText(order)
          : `Paid with ${paidWith}. Pickup was set for ${pickup} at ${pickupPlace}.`}
      </p>
      {notice && <Notice>{notice}</Notice>}
      <OrderedLines
        lines={lines.map((line) => ({
          quantity: line.quantity,
          description: itemText(line),
          note: extrasText(line.extras),
          amount: formatMoney(line.amount),
        }))}
      />
    </>
  )
}

interface EditableLineProps {
  line: DraftLine
  position: number
  disabled: boolean
  isShowingExtras: boolean
  onShowExtras: (isShown: boolean) => void
  onRemove: () => void
}

function EditableLine({
  line,
  position,
  disabled,
  isShowingExtras,
  onShowExtras,
  onRemove,
}: EditableLineProps) {
  const dispatch = useFlowDispatch<PlaceOrderFlow>()
  const { itemId: item, name, quantity, size, sizes } = line
  const extras = findMenuItem(item).extras
  const chosenExtras = line.extras.map(({ id }) => id)
  return (
    <OrderLine
      name={name}
      amount={formatMoney(amountOf(line))}
      quantity={quantity}
      maximumQuantity={MAXIMUM_QUANTITY}
      position={position}
      disabled={disabled}
      onQuantityChange={(next) =>
        void dispatch({ type: 'CHANGE_QUANTITY', item, index: position, quantity: next })
      }
      onRemove={onRemove}
    >
      {sizes.length > 1 && (
        <OptionStrip
          label={`${name} Size`}
          options={sizes.map((option) => ({
            id: option.size,
            label: sizeNames[option.size],
            accessibilityLabel: `${sizeNames[option.size]} ${name}`,
          }))}
          selectedId={size}
          disabled={disabled}
          position={position}
          onSelect={(selected) =>
            void dispatch({ type: 'CHANGE_SIZE', item, index: position, size: selected })
          }
        />
      )}
      {extras.length > 0 && (
        <ExtrasBar
          name={name}
          chosen={extras.filter(({ id }) => chosenExtras.includes(id)).map((extra) => extra.name)}
          isOpen={isShowingExtras}
          disabled={disabled}
          onPress={() => onShowExtras(!isShowingExtras)}
        >
          <ExtraOptions
            label={`${name} Extras`}
            options={toExtraOptions(extras)}
            selectedIds={chosenExtras}
            position={position}
            disabled={disabled}
            onToggle={(extra) =>
              void dispatch({
                type: chosenExtras.includes(extra) ? 'REMOVE_EXTRA' : 'ADD_EXTRA',
                extra,
                item,
                index: position,
              })
            }
          />
        </ExtrasBar>
      )}
    </OrderLine>
  )
}
