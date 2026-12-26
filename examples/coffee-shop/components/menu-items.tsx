import { Button } from './button.tsx'

export interface MenuItemTextProps {
  description: string
  /** As text, "$4.25 to $5.25" */
  price?: string
}

/** What an item is and costs, on white paper or on a printed block */
export function MenuItemText({ description, price }: MenuItemTextProps) {
  return (
    <div>
      <p>{description}</p>
      {price && <p className="menu-item-price">{price}</p>}
    </div>
  )
}

export interface MenuItemsProps<Id extends string> {
  /** What the items are, for a screen reader */
  label: string
  items: readonly (MenuItemTextProps & { id: Id; name: string })[]
  onChoose: (id: Id) => void
}

/** A part of the printed menu, with a button to choose each item */
export function MenuItems<Id extends string>({ label, items, onChoose }: MenuItemsProps<Id>) {
  return (
    <ul className="menu-items" aria-label={label}>
      {items.map(({ id, name, description, price }) => (
        <li key={id} data-item={id}>
          <div className="menu-item">
            <h3 className="menu-item-name">{name}</h3>
            <MenuItemText description={description} price={price} />
          </div>
          <Button variant="secondary" aria-label={`Choose ${name}`} onClick={() => onChoose(id)}>
            Choose
          </Button>
        </li>
      ))}
    </ul>
  )
}
