import type { PlaceOrderFlow } from '@intentflow/coffee-shop/flows/order/place/definition.ts'
import {
  extrasText,
  itemText,
  placedTitle,
  refundText,
  sizeNames,
  timeText,
  toExtraOptions,
} from '@intentflow/coffee-shop/flows/shared/format.ts'
import { useFollowUp } from '@intentflow/coffee-shop/flows/shared/use-follow-up.ts'
import { useOpenExtras } from '@intentflow/coffee-shop/flows/shared/use-open-extras.ts'
import { findMenuItem } from '@intentflow/coffee-shop/shop/menu.ts'
import { formatMoney } from '@intentflow/coffee-shop/shop/money.ts'
import {
  amountOf,
  MAXIMUM_QUANTITY,
  totalOf,
  type DraftLine,
} from '@intentflow/coffee-shop/shop/order.ts'
import { useFlow, useFlowDispatch, useFlowProps, useFlowState } from '@intentflow/react'
import { useRef } from 'react'
import { View, type HostInstance } from 'react-native'
import { moveScreenReaderTo, useAnnouncement } from '../components/accessibility.ts'
import { Button } from '../components/button.tsx'
import { CardActions } from '../components/card.tsx'
import { ExtraOptions } from '../components/extra-options.tsx'
import { ExtrasBar } from '../components/extras-bar.tsx'
import { NamePanel } from '../components/name-panel.tsx'
import { Notice } from '../components/notice.tsx'
import { OptionStrip } from '../components/option-strip.tsx'
import { OrderedLines } from '../components/ordered-lines.tsx'
import { OrderLine, OrderLineList } from '../components/order-line.tsx'
import { PaymentOptions } from '../components/payment-options.tsx'
import { Print } from '../components/print.tsx'
import { Problem } from '../components/problem.tsx'
import { Total } from '../components/total.tsx'
import { FlowFrame } from './shared/flow-frame.tsx'

const emptyText = 'Nothing here yet. Add something from the menu.'

export function PlaceOrder() {
  const { paymentMethods, pickupPlace, order } = useFlowProps<PlaceOrderFlow>()
  const { context, matches, can, hasTag } = useFlowState<PlaceOrderFlow>()
  const dispatch = useFlowDispatch<PlaceOrderFlow>()
  const { dismiss } = useFlow()
  const tracking = useFollowUp()
  const { lines, receipt, failure } = context
  const isPaying = hasTag('busy')
  const isFailed = matches('failed')
  const isDone = matches('confirmed')
  const isCancelled = isDone && order?.status === 'cancelled'
  const isEmpty = lines.length === 0
  const total = formatMoney(receipt?.total ?? totalOf(lines))
  const title = receipt ? placedTitle(receipt.orderId, order) : 'Your Order'

  // Nothing else says these two. The rest of the order is read out by its own parts, and that it is cancelled by the
  // tracker or the dialog
  useAnnouncement(
    receipt && !isCancelled ? `${title}. Pickup: ${timeText(receipt.readyAt)}` : undefined,
  )
  useAnnouncement(isEmpty ? emptyText : undefined)

  const [label, press] = isDone
    ? [tracking.label ?? 'Track Order', tracking.open]
    : isFailed
      ? [`Try Again: ${total}`, () => dispatch('RETRY')]
      : [`Place Order: ${total}`, () => dispatch('CONFIRM')]
  const discard = (
    <Button variant="ghost" disabled={isPaying} onPress={() => void dismiss()}>
      Discard
    </Button>
  )

  return (
    <FlowFrame
      title={title}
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
      {!isEmpty && !isDone && <Print>{`Pickup at ${pickupPlace}.`}</Print>}
      {!isEmpty && <Total amount={total} />}
      {!isEmpty && !isCancelled && (
        <CardActions>
          <Button
            icon={isDone ? undefined : 'box'}
            busy={isPaying || (isDone && tracking.isOpening)}
            onPress={() => void press()}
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
  const addItemRef = useRef<HostInstance>(null)
  /** The one line whose extras are open */
  const [openExtras, setOpenExtras] = useOpenExtras(lines)
  const isEditable = matches('reviewing') || matches('choosingItem')
  // Nothing moves under the finger while the first payment runs
  const isOpen = isEditable || (hasTag('busy') && failure === null)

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
        <Print>{emptyText}</Print>
      ) : (
        <OrderLineList>
          {lines.map((line, position) => (
            // oxlint-disable react/no-array-index-key -- a line has no id, and events name it by its position
            <EditableLine
              key={position}
              line={line}
              position={position}
              isLast={position === lines.length - 1}
              disabled={!isEditable}
              isShowingExtras={openExtras === position}
              onShowExtras={(isShown) => setOpenExtras(isShown ? position : null)}
              onRemove={() => {
                // The button goes with the last line, so the screen reader moves on to what comes after
                if (position === lines.length - 1) moveScreenReaderTo(addItemRef.current)
                void dispatch({ type: 'REMOVE_ITEM', item: line.itemId, index: position })
              }}
            />
            // oxlint-enable react/no-array-index-key
          ))}
        </OrderLineList>
      )}
      <Button
        ref={addItemRef}
        variant="secondary"
        icon="plus"
        disabled={!isEditable}
        onPress={() => void dispatch('ADD_ITEM')}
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
      <Print>
        {isCancelled
          ? refundText(order)
          : `Paid with ${paidWith}. Pickup was set for ${pickup} at ${pickupPlace}.`}
      </Print>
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
  isLast: boolean
  disabled: boolean
  isShowingExtras: boolean
  onShowExtras: (isShown: boolean) => void
  onRemove: () => void
}

function EditableLine({
  line,
  position,
  isLast,
  disabled,
  isShowingExtras,
  onShowExtras,
  onRemove,
}: EditableLineProps) {
  const dispatch = useFlowDispatch<PlaceOrderFlow>()
  const { itemId: item, name, quantity, size, sizes } = line
  const reference = { item, index: position }
  const extras = findMenuItem(item).extras
  const chosenExtras = line.extras.map(({ id }) => id)
  return (
    <OrderLine
      name={name}
      amount={formatMoney(amountOf(line))}
      quantity={quantity}
      maximumQuantity={MAXIMUM_QUANTITY}
      position={position}
      isLast={isLast}
      disabled={disabled}
      onQuantityChange={(next) =>
        void dispatch({ type: 'CHANGE_QUANTITY', ...reference, quantity: next })
      }
      onRemove={onRemove}
    >
      {(sizes.length > 1 || extras.length > 0) && (
        <View style={{ gap: 8 }}>
          {sizes.length > 1 && (
            <OptionStrip
              options={sizes.map((option) => ({
                id: option.size,
                label: sizeNames[option.size],
                accessibilityLabel: `${sizeNames[option.size]} ${name}`,
              }))}
              selectedId={size}
              disabled={disabled}
              position={position}
              onSelect={(selected) =>
                void dispatch({ type: 'CHANGE_SIZE', ...reference, size: selected })
              }
            />
          )}
          {extras.length > 0 && (
            <ExtrasBar
              name={name}
              chosen={extras
                .filter(({ id }) => chosenExtras.includes(id))
                .map((extra) => extra.name)}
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
                    ...reference,
                  })
                }
              />
            </ExtrasBar>
          )}
        </View>
      )}
    </OrderLine>
  )
}
