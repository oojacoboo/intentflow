/**
 * Publishes Flows to a host that renders A2UI v1.0, such as a CopilotKit app
 *
 * This only helps a host that has registered your Flow components under the catalog's component
 * names. A host that knows nothing but A2UI's basic catalog renders none of them. A surface carries
 * the props, state and context; the display mode, accepted events and follow-up have no place in A2UI.
 *
 * Turn each snapshot of a client into a surface with `flowSnapshotToA2ui`, and give what the user presses
 * in it to `client.send`, with `a2uiActionToEvent`. So a press never reaches a model.
 */
export { a2uiComponentName, flowsToA2uiCatalog } from './a2ui/catalog.ts'
export type { A2uiCatalog, A2uiComponentSchema } from './a2ui/catalog.ts'

export {
  A2UI_ACTION_NAME,
  A2UI_ACTIVITY_TYPE,
  a2uiActionToEvent,
  flowSnapshotToA2ui,
} from './a2ui/surface.ts'
export type {
  A2uiActivityContent,
  A2uiMessage,
  CreateSurfaceMessage,
  DeleteSurfaceMessage,
} from './a2ui/surface.ts'
