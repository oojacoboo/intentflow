import { useIntentFlow } from '@intentflow/react'
import type { Composer, ComposerState } from './composer.ts'
import { modelSuggestions, suggestions } from './suggestions.ts'

export interface SuggestionListProps {
  composer: Composer
  state: ComposerState
  hasModel: boolean
}

/** Prompts to start from */
export function SuggestionList({ composer, state: { isStopping }, hasModel }: SuggestionListProps) {
  const { isAnswering } = useIntentFlow()
  return (
    <ul className="suggestions" aria-label="Suggestions">
      {[...(hasModel ? modelSuggestions : []), ...suggestions].map((suggestion) => (
        <li key={suggestion}>
          <button
            type="button"
            aria-disabled={isAnswering || isStopping}
            onClick={({ detail }) => {
              // Not for the second half of a double click
              if (detail <= 1) composer.suggest(suggestion)
            }}
          >
            {suggestion}
          </button>
        </li>
      ))}
    </ul>
  )
}
