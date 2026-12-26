import type { ReactNode } from 'react'
import { View } from 'react-native'
import { colors, corner, printedLine } from './design.ts'
import { Handwriting } from './handwriting.tsx'
import { useLayout } from './layout.ts'
import { Strike } from './marks.tsx'
import { OnBlueContext, Print } from './print.tsx'

export interface NamePanelProps {
  /** The customer's first name */
  name: string
  /** The time of day, "8:40 AM" */
  pickup: string
  /** Struck through, for an order that is cancelled or about to be. Say so in the text too */
  struck?: boolean
}

/** Of the letters of the handwriting on average, as a part of the size */
const letterWidth = 0.42
const pickupWidth = 156

/** The white panel on a cup: whose it is and when it is picked up */
export function NamePanel({ name, pickup, struck = false }: NamePanelProps) {
  const { scale, innerWidth, isTight, isStacked } = useLayout()
  const [time = '', half = ''] = pickup.split(/\s/)
  const roomForName = innerWidth - (isStacked ? 0 : pickupWidth * scale) - 24
  return (
    <OnBlueContext value={false}>
      <View
        style={{
          flexDirection: isStacked ? 'column' : 'row',
          backgroundColor: colors.cupWhite,
          borderRadius: corner,
        }}
      >
        <Part label="Name" text={name} style={isStacked ? undefined : { flex: 1 }}>
          {/* A long name gets smaller, and breaks once it would be too small to read */}
          <Handwriting
            size={Math.min(92, roomForName / (name.length * letterWidth * scale))}
            tilt={-4}
          >
            {name}
          </Handwriting>
        </Part>
        <View
          style={{
            [isStacked ? 'height' : 'width']: printedLine,
            backgroundColor: colors.printBlue,
          }}
        />
        <Part
          label="Pickup"
          text={pickup}
          style={isStacked ? undefined : { minWidth: isTight ? 0 : pickupWidth * scale }}
        >
          <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 6 }}>
            <Handwriting size={isTight ? 44 : 58} tilt={-3}>
              {time}
            </Handwriting>
            <Print weight={800}>{half}</Print>
          </View>
        </Part>
        {struck && <Strike />}
      </View>
    </OnBlueContext>
  )
}

interface PartProps {
  label: string
  text: string
  style?: { flex: number } | { minWidth: number }
  children: ReactNode
}

const Part = ({ label, text, style, children }: PartProps) => (
  <View
    accessible
    accessibilityLabel={`${label}: ${text}`}
    style={[
      {
        justifyContent: 'space-between',
        alignItems: 'flex-start',
        paddingTop: 12,
        paddingRight: 10,
        paddingBottom: 8,
        paddingLeft: 14,
      },
      style,
    ]}
  >
    <Print size={14} weight={700} leading={1.3}>
      {label}
    </Print>
    {children}
  </View>
)
