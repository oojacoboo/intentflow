import { useIntentFlow } from '@intentflow/react'

export function Question() {
  const { clarification, invoke, prompt } = useIntentFlow()
  return clarification?.options?.map(({ label, intentId, entities, replaces, text }) => (
    <button
      key={label}
      type="button"
      onClick={() =>
        // `replaces` names the open Flow that this answer takes the place of
        void (intentId ? invoke(intentId, entities, { replaces }) : prompt(text ?? label))
      }
    >
      {label}
    </button>
  ))
}
