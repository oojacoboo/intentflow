import { Handwriting } from './handwriting.tsx'
import { Strike } from './marks.tsx'

export interface NamePanelProps {
  /** The customer's first name */
  name: string
  /** The time of day, "8:40 AM" */
  pickup: string
  /** Struck through, for an order that is cancelled or about to be. Say so in the text too */
  struck?: boolean
}

/** The white panel on a cup: whose it is and when it is picked up */
export function NamePanel({ name, pickup, struck = false }: NamePanelProps) {
  const [time = '', half] = pickup.split(/\s/)
  return (
    <div className="name-panel">
      <dl>
        <div>
          <dt>Name</dt>
          <dd className="name-panel-name">
            <Handwriting tilt={-4}>{name}</Handwriting>
          </dd>
        </div>
        <div>
          <dt>Pickup</dt>
          <dd className="name-panel-pickup">
            <Handwriting tilt={-3}>{time}</Handwriting> {half}
          </dd>
        </div>
      </dl>
      {struck && <Strike />}
    </div>
  )
}
