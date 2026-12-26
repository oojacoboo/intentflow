import { embedMany, type EmbeddingModel } from 'ai'
import type { Embed } from '../matching/embedding.ts'

/** The embedding function that `embeddingMatcher` takes, on any AI SDK embedding model */
export function aiSdkEmbed(model: EmbeddingModel): Embed {
  return async (texts, signal) => {
    const { embeddings } = await embedMany({ model, values: texts, abortSignal: signal })
    return embeddings
  }
}
