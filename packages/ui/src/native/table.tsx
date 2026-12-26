import type { ReactNode } from 'react'
import { type Role, View } from 'react-native'
import type { TableColumn, TableProps } from '../types.ts'
import { useNativeAccessibility } from './accessibility.ts'
import { fill, InsideRowContext, row as inRow, useBox } from './layout.ts'
import { drawChildren, Text } from './text.tsx'
import { useToStyle } from './use-to-style.ts'

/** Draws each row as cells of equal width, since React Native has no table layout */
export function Table<Row>(props: TableProps<Row>) {
  const { columns, rows, keyExtractor, caption } = props
  const toStyle = useToStyle()
  const box = useBox()
  const accessibility = useNativeAccessibility(props)
  const rowStyle = [inRow, { borderBottomWidth: 1 }, toStyle({ borderColor: '$border' })]
  return (
    <View
      {...accessibility}
      role={props.accessibilityRole ? undefined : 'table'}
      style={[box, toStyle(props)]}
    >
      <InsideRowContext value={false}>
        {caption !== undefined && (
          <Text variant="caption" padding="$2">
            {caption}
          </Text>
        )}
        <View role="row" style={rowStyle}>
          {columns.map(({ key, header, align }) => (
            <Cell key={key} role="columnheader" align={align}>
              {header}
            </Cell>
          ))}
        </View>
        {rows.map((row, index) => (
          <View key={keyExtractor ? keyExtractor(row, index) : index} role="row" style={rowStyle}>
            {columns.map((column) => (
              <Cell
                key={column.key}
                role={column.rowHeader ? 'rowheader' : 'cell'}
                align={column.align}
              >
                {column.render
                  ? column.render(row, index)
                  : (row[column.key as keyof Row] as ReactNode)}
              </Cell>
            ))}
          </View>
        ))}
      </InsideRowContext>
    </View>
  )
}

const sides = { left: 'flex-start', center: 'center', right: 'flex-end' } as const

interface CellProps {
  role: Role
  align: TableColumn<unknown>['align']
  children: ReactNode
}

function Cell({ role, align = 'left', children }: CellProps) {
  const toStyle = useToStyle()
  const fontWeight = role === 'cell' ? 'normal' : 600
  return (
    <View role={role} style={[fill, toStyle({ padding: '$2', alignItems: sides[align] })]}>
      {drawChildren(children, { textAlign: align, fontWeight })}
    </View>
  )
}
