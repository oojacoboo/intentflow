import type { Provider } from './settings.ts'

export interface ModelChoice {
  id: string
  title: string
  /** In US dollars per million tokens of a prompt under 100,000 tokens, as listed in December 2026 */
  price: { input: number; output: number }
  note?: string
}

/** The models `make configure` offers. Any other id can be typed there */
export const modelChoices: Record<Provider, [ModelChoice, ...ModelChoice[]]> = {
  // https://platform.claude.com/docs/en/about-claude/models/overview
  anthropic: [
    {
      id: 'claude-opus-5-6',
      title: 'Claude Opus 5.6',
      price: { input: 4, output: 20 },
      note: 'the account needs 30-day data retention',
    },
    { id: 'claude-sonnet-5-6', title: 'Claude Sonnet 5.6', price: { input: 2, output: 10 } },
    { id: 'claude-haiku-5-5', title: 'Claude Haiku 5.5', price: { input: 0.1, output: 0.5 } },
  ],
  // https://developers.openai.com/api/docs/models
  openai: [
    { id: 'gpt-6.2-sol', title: 'GPT-6.2 Sol', price: { input: 2, output: 10 } },
    { id: 'gpt-6.3-astra', title: 'GPT-6.3 Astra', price: { input: 8, output: 40 } },
    { id: 'gpt-6.1-terra', title: 'GPT-6.1 Terra', price: { input: 1, output: 5 } },
    { id: 'gpt-6-luna', title: 'GPT-6 Luna', price: { input: 0.1, output: 0.5 } },
  ],
}

export const defaultModels: Record<Provider, string> = {
  anthropic: modelChoices.anthropic[0].id,
  openai: modelChoices.openai[0].id,
}
