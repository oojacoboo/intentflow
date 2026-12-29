import type { FlowSnapshot } from '@intentflow/core'
import { expectTypeOf } from 'vitest'
import type { McpServerOptions } from './index.ts'
import type { FlowViewOptions } from './view.ts'

type Words = { text?: string | undefined; tellUser?: string | undefined }
type Presentation = 'card' | 'words' | 'unknown'
type DescribeForModel = (
  snapshot: FlowSnapshot,
  about: { presentation: Presentation },
) => string | Words | undefined

// One function serves both, and both do without it
expectTypeOf<McpServerOptions['describeForModel']>().toEqualTypeOf<DescribeForModel | undefined>()
expectTypeOf<FlowViewOptions['describeForModel']>().toEqualTypeOf<DescribeForModel | undefined>()
expectTypeOf<McpServerOptions['instructions']>().toEqualTypeOf<string | undefined>()
expectTypeOf<object>().toExtend<Pick<McpServerOptions, 'describeForModel' | 'instructions'>>()
expectTypeOf<object>().toExtend<Pick<FlowViewOptions, 'describeForModel'>>()

// One that does not go by the host stays as it is
expectTypeOf<(snapshot: FlowSnapshot) => string>().toExtend<DescribeForModel>()

// The words have to be there when the result goes out
expectTypeOf<() => Promise<string>>().not.toExtend<DescribeForModel>()
