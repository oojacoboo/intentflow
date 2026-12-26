import { useContext, useLayoutEffect, useRef } from 'react'
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  View,
  type ViewStyle,
} from 'react-native'
import type { CloseButtonProps, DisplayMode, FlowContainerProps, SafeAreaInsets } from '../types.ts'
import { useAnnouncement } from './accessibility.ts'
import { Button } from './button.tsx'
import { fill, InsideRowContext } from './layout.ts'
import { InsetsContext, OutsideOverlayHost, OverlayModal } from './overlay-host.tsx'
import { drawChildren } from './text.tsx'
import { ThemeContext } from './theme-provider.tsx'
import { useToStyle } from './use-to-style.ts'

type OverlayMode = Exclude<DisplayMode, 'inline'>

// The longest gap between the two taps of a double tap
const gestureMilliseconds = 500

const frames: Readonly<Record<OverlayMode, ViewStyle>> = {
  modal: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  sheet: { flex: 1, justifyContent: 'flex-end' },
  fullscreen: { flex: 1 },
}

const panels: Readonly<Record<OverlayMode, ViewStyle>> = {
  modal: { width: '100%', maxWidth: 512, maxHeight: '85%', overflow: 'hidden' },
  sheet: { maxHeight: '85%', overflow: 'hidden' },
  fullscreen: { flex: 1 },
}

/** Presents a Flow in its display mode: in place, or as an overlay above the screen */
export function FlowContainer(props: FlowContainerProps) {
  if (props.displayMode !== 'inline') return <Overlay {...props} displayMode={props.displayMode} />
  return (
    <View nativeID={props.instanceId}>
      <FlowContent>{props.children}</FlowContent>
    </View>
  )
}

function FlowContent({ children }: Pick<FlowContainerProps, 'children'>) {
  return (
    <OutsideOverlayHost>
      <InsideRowContext value={false}>{drawChildren(children)}</InsideRowContext>
    </OutsideOverlayHost>
  )
}

function Overlay({
  displayMode,
  dismissable,
  onDismiss,
  instanceId,
  accessibilityLabel,
  closeLabel = 'Close',
  closeButton: CloseButton = DefaultCloseButton,
  children,
}: FlowContainerProps & { displayMode: OverlayMode }) {
  const theme = useContext(ThemeContext)
  const toStyle = useToStyle()
  const isDismissing = useRef(false)
  const openedAt = useRef(-Infinity)
  const pressBeganOnBackdrop = useRef(false)
  const insets = useContext(InsetsContext)

  // VoiceOver does not read the label of a view that holds others
  useAnnouncement(accessibilityLabel)

  useLayoutEffect(() => {
    openedAt.current = Date.now()
  }, [])

  function requestDismiss() {
    if (!dismissable || isDismissing.current) return
    const endOfGesture = new Promise<void>((resolve) => {
      setTimeout(() => resolve(), gestureMilliseconds)
    })
    const outcome = Promise.resolve(onDismiss())
    isDismissing.current = true
    void outcome
      .finally(() => endOfGesture)
      .finally(() => {
        isDismissing.current = false
      })
  }

  const isFullscreen = displayMode === 'fullscreen'
  const { borderRadius } = toStyle({ borderRadius: '$lg' })
  const corners: Readonly<Record<OverlayMode, ViewStyle>> = {
    modal: { borderRadius },
    sheet: { borderTopLeftRadius: borderRadius, borderTopRightRadius: borderRadius },
    fullscreen: {},
  }
  const background = toStyle({ backgroundColor: '$background' })
  const gutter = Number(toStyle({ padding: '$4' }).paddingTop)
  // React Native's own SafeAreaView works on iOS only, is deprecated, and warns when it is used
  const Panel = insets ? View : SafeAreaView

  return (
    <OverlayModal
      animationType={displayMode === 'modal' ? 'fade' : 'slide'}
      // Android's back button. It never closes the Modal by itself, so the owner decides
      onRequestClose={requestDismiss}
    >
      <ThemeContext value={theme}>
        <KeyboardAvoidingView
          behavior="padding"
          // Android resizes the modal itself, and a fullscreen one only has to scroll
          enabled={Platform.OS === 'ios' && !isFullscreen}
          style={fill}
        >
          {!isFullscreen && (
            <Pressable
              // A screen reader leaves with the Close button instead
              accessible={false}
              testID="intentflow-backdrop"
              onPressIn={() => {
                // The second tap of a double tap on what opened the overlay lands on its backdrop
                pressBeganOnBackdrop.current = Date.now() - openedAt.current >= gestureMilliseconds
              }}
              onPress={() => {
                if (pressBeganOnBackdrop.current) requestDismiss()
              }}
              style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(0,0,0,0.5)' }]}
            />
          )}
          <View
            // Lets a tap beside the panel through to the backdrop
            pointerEvents="box-none"
            style={[
              frames[displayMode],
              displayMode === 'modal' && insetPadding(insets, gutter),
              isFullscreen && background,
            ]}
          >
            <Panel
              nativeID={instanceId}
              accessibilityViewIsModal
              accessibilityLabel={accessibilityLabel}
              style={[
                panels[displayMode],
                corners[displayMode],
                background,
                insets && panelInsets(displayMode, insets),
              ]}
            >
              {dismissable && (
                <View style={{ alignItems: 'flex-end' }}>
                  <CloseButton accessibilityLabel={closeLabel} onPress={requestDismiss} />
                </View>
              )}
              <ScrollView
                // Moves the field being typed in above the keyboard. The other modes move as a whole,
                // and scrolling as well would take the field out of sight
                automaticallyAdjustKeyboardInsets={isFullscreen}
                keyboardShouldPersistTaps="handled"
                style={isFullscreen ? fill : { flexGrow: 0 }}
                contentContainerStyle={[
                  toStyle({ gap: '$2', padding: '$4' }),
                  dismissable && { paddingTop: 0 },
                  isFullscreen && { flexGrow: 1 },
                ]}
              >
                <FlowContent>{children}</FlowContent>
              </ScrollView>
            </Panel>
          </View>
        </KeyboardAvoidingView>
      </ThemeContext>
    </OverlayModal>
  )
}

function DefaultCloseButton(props: CloseButtonProps) {
  return (
    <Button variant="ghost" {...props}>
      ×
    </Button>
  )
}

/** Keeps the space the system bars take free, and at least the gutter */
function insetPadding(insets: SafeAreaInsets | undefined, gutter = 0): ViewStyle {
  return {
    paddingTop: Math.max(gutter, insets?.top ?? 0),
    paddingRight: Math.max(gutter, insets?.right ?? 0),
    paddingBottom: Math.max(gutter, insets?.bottom ?? 0),
    paddingLeft: Math.max(gutter, insets?.left ?? 0),
  }
}

/** The sides on which a panel reaches the edge of the screen */
function panelInsets(displayMode: OverlayMode, insets: SafeAreaInsets): ViewStyle | undefined {
  if (displayMode === 'modal') return undefined
  const { paddingTop, ...belowTop } = insetPadding(insets)
  return displayMode === 'sheet' ? belowTop : { paddingTop, ...belowTop }
}
