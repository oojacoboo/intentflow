import { View } from 'react-native'
import { useAnnouncement } from './accessibility.ts'
import { Print } from './print.tsx'

export interface StatusTextProps {
  /** "Preparing" */
  status: string
  /** What it means for the customer */
  children: string
  /** Whether a change is said elsewhere */
  isSilent?: boolean
}

/** How things stand, in words on a printed block. A change is read out */
export function StatusText({ status, children, isSilent }: StatusTextProps) {
  useAnnouncement(`${status}. ${children}`, { isSilent })
  return (
    <View style={{ gap: 2 }}>
      <Print accessibilityRole="header" size={28} weight={900} leading={1.2} tracking={-0.025}>
        {status}
      </Print>
      <Print>{children}</Print>
    </View>
  )
}
