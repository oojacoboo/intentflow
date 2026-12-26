import type { ReactNode } from 'react'
import {
  Button,
  createTheme,
  FlowContainer,
  Input,
  List,
  type ListProps,
  Stack,
  Table,
  type TableProps,
  Text,
  ThemeProvider,
} from './index.ts'

interface Order {
  id: number
  item: string
  placedAt: Date
}

const orders: Order[] = []

export const accepted = (
  <>
    <Stack padding="$4" gap="$md" margin={12} width="50%" maxWidth={480} />
    <Stack backgroundColor="$surface" borderColor="#abc" borderRadius="$full" />
    <Text color="rgb(0 0 0 / 0.5)" fontSize="$7" />
    <Text color="transparent" fontSize={18} fontWeight={600} />
    <List items={['Latte', 'Mocha']} />
    <List
      items={orders}
      renderItem={(order) => order.item}
      keyExtractor={(order) => `${order.id}`}
    />
    <Table
      rows={orders}
      columns={[
        { key: 'item', header: 'Item', rowHeader: true },
        { key: 'placedAt', header: 'Placed', render: (order) => order.placedAt.toISOString() },
        { key: 'actions', header: 'Actions', render: () => null },
      ]}
    />
    <ThemeProvider theme={createTheme({ colors: { primary: 'var(--host-accent)' } })} />
    <FlowContainer
      displayMode="sheet"
      dismissable
      onDismiss={() => Promise.resolve()}
      instanceId="1"
      closeButton={Button}
    />
  </>
)

export function OrderList<Entry>(props: ListProps<Entry>) {
  return <List {...props} />
}

export function OrderTable<Row>(props: TableProps<Row>) {
  return <Table {...props} />
}

export const drinks: ListProps<string> = { items: ['Latte'] }

export const optionalRenderer = (renderItem?: (name: string) => ReactNode) => (
  <List items={['Latte']} renderItem={renderItem} />
)

// @ts-expect-error unknown space token
export const unknownSpace = <Stack padding="$40" />

// @ts-expect-error unknown color token
export const unknownColor = <Text color="$textMutde" />

// @ts-expect-error unknown token on a gap
export const unknownGap = <Stack gap="$medium" />

// @ts-expect-error a color token is not a space token
export const wrongScale = <Stack padding="$primary" />

// @ts-expect-error not a CSS length
export const bareWord = <Stack padding="large" />

// @ts-expect-error a CSS length React Native has no equal of
export const webLength = <Stack width="calc(100% - 2rem)" />

// @ts-expect-error a host's custom property is reached through a theme token
export const webColor = <Text color="var(--host-text)" />

// @ts-expect-error React Native font sizes are numbers
export const relativeFontSize = <Text fontSize="120%" />

// @ts-expect-error style props are a whitelist
export const unlistedStyle = <Stack zIndex={10} />

// @ts-expect-error there is no style escape hatch
export const rawStyle = <Stack style={{ padding: 4 }} />

// @ts-expect-error unknown variant
export const unknownVariant = <Button variant="danger" />

// @ts-expect-error an input always has a label
export const unlabelledInput = <Input value="" />

// @ts-expect-error orders are objects, which React cannot render as they are
export const listWithoutRenderer = <List items={orders} />

export const tableWithoutRenderer = (
  // @ts-expect-error a Date needs a render function
  <Table rows={orders} columns={[{ key: 'placedAt', header: 'Placed' }]} />
)

const Untouchable = (_props: { accessibilityLabel: string; onClick: () => void }) => null

export const wrongCloseButton = (
  <FlowContainer
    displayMode="modal"
    dismissable
    onDismiss={() => {}}
    instanceId="1"
    // @ts-expect-error an overlay gives its button onPress, not onClick
    closeButton={Untouchable}
  />
)

// @ts-expect-error unknown scale
export const unknownScale = createTheme({ colours: { primary: '#7c3aed' }, spacing: {} })
