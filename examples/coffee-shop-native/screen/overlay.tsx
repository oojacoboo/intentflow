import type { DisplayMode } from '@intentflow/core'
import type { FlowHostContainerProps } from '@intentflow/react'
import { FlowContainer, ThemeProvider, type CloseButtonProps } from '@intentflow/ui'
import type { ComponentType } from 'react'
import { View } from 'react-native'
import { CloseButton } from '../components/close-button.tsx'
import { gutter } from '../components/design.ts'
import { PlaceContext } from '../components/layout.ts'
import { modalTheme, sheetTheme, theme } from './theme.ts'

/** FlowContainer draws its button by itself, so the button cannot ask where it is */
const closeButtons: Partial<Record<DisplayMode, ComponentType<CloseButtonProps>>> = {
  modal: (props) => <CloseButton place="modal" {...props} />,
  sheet: (props) => <CloseButton place="sheet" {...props} />,
  fullscreen: (props) => <CloseButton place="fullscreen" {...props} />,
}

/** `FlowContainer` in the shop's look, with the card of the Flow up to the edges of its panel */
export function ShopOverlay({ children, ...props }: FlowHostContainerProps) {
  return (
    <ThemeProvider theme={props.displayMode === 'modal' ? modalTheme : sheetTheme}>
      <FlowContainer {...props} closeButton={closeButtons[props.displayMode]}>
        {/* The panel is drawn in the OverlayHost, out of reach of a context around the container */}
        <ThemeProvider theme={theme}>
          <PlaceContext value={props.displayMode}>
            {/* FlowContainer keeps $4 free around its content, but none above it beside a Close button */}
            <View
              style={{
                marginHorizontal: -gutter,
                marginTop: props.dismissable ? 0 : -gutter,
                marginBottom: -gutter,
              }}
            >
              {children}
            </View>
          </PlaceContext>
        </ThemeProvider>
      </FlowContainer>
    </ThemeProvider>
  )
}
