import type { ReactNode } from 'react'
import type { TableColumn, TableProps } from '../types.ts'
import { ariaAttributes } from './accessibility.ts'
import { BaseStyle } from './base-style.tsx'
import { toCss } from './style.ts'

export function Table<Row>(props: TableProps<Row>) {
  const { columns, rows, keyExtractor, caption } = props
  return (
    <>
      <BaseStyle />
      <div className="if-box if-table-scroll" style={toCss(props)}>
        <table {...ariaAttributes(props)} className="if-table">
          {caption !== undefined && <caption>{caption}</caption>}
          <thead>
            <tr>
              {columns.map((column) => (
                <th key={column.key} scope="col" style={alignment(column)}>
                  {column.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => (
              <tr key={keyExtractor ? keyExtractor(row, index) : index}>
                {columns.map((column) =>
                  column.rowHeader ? (
                    <th key={column.key} scope="row" style={alignment(column)}>
                      {renderCell(column, row, index)}
                    </th>
                  ) : (
                    <td key={column.key} style={alignment(column)}>
                      {renderCell(column, row, index)}
                    </td>
                  ),
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}

function alignment<Row>({ align = 'left' }: TableColumn<Row>) {
  return toCss({ textAlign: align })
}

function renderCell<Row>(column: TableColumn<Row>, row: Row, index: number): ReactNode {
  return column.render ? column.render(row, index) : (row[column.key as keyof Row] as ReactNode)
}
