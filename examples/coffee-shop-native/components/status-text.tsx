import { View } from 'react-native'
import { useAnnouncement } from './accessibility.ts'
import { Print } from './print.tsx'

export interface StatusTextProps {
  /** "Preparing" */
  status: string
  /** What it means for the customer */
  children: string
}

/** How things stand, in words on a printed block. A change is read out */
export function StatusText({ status, children }: StatusTextProps) {
  useAnnouncement(`${status}. ${children}`)
  return (
    <View style={{ gap: 2 }}>
      <Print accessibilityRole="header" size={28} weight={900} leading={1.2} tracking={-0.025}>
        {status}
      </Print>
      <Print>{children}</Print>
    </View>
  )
}
