// oxlint-disable-next-line import/no-unassigned-import -- first, as it is for the schemas that the others make
import './without-eval.ts'
import { mountFlowView } from '@intentflow/mcp/view'
import { loadFonts } from '../../components/fonts.ts'
// oxlint-disable-next-line import/no-unassigned-import -- a style sheet has nothing to assign
import '../../components/styles.css'
import { components, definitions } from '../../flows/index.ts'
import { SummaryStrip } from '../../flows/shared/flow-frame.tsx'
import { ShopFlow } from './shop-flow.tsx'

loadFonts()
mountFlowView({
  flows: definitions,
  registry: components,
  container: ShopFlow,
  strip: SummaryStrip,
})
