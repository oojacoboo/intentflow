import { CheckMark, HalfCheckMark } from './marks.tsx'

export interface StatusStep {
  name: string
  /** `now` is under way, `later` has not begun */
  progress: 'done' | 'now' | 'later'
  /** Where the order is; a step can be the current one and done, as when it is ready */
  isCurrent?: boolean
}

/** How far an order is: a check mark is done, half a check mark is under way */
export function StatusStrip({ steps }: { steps: readonly StatusStep[] }) {
  return (
    <ol className="status-strip" aria-label="Progress">
      {steps.map(({ name, progress, isCurrent }, position) => (
        <li
          key={name}
          className={progress === 'later' ? undefined : 'status-reached'}
          aria-current={isCurrent ? 'step' : undefined}
        >
          {progress === 'done' && <CheckMark variant={position} />}
          {progress === 'now' && <HalfCheckMark />}
          <span>{name}</span>
          {progress !== 'later' && (
            <span className="visually-hidden">{progress === 'done' ? 'Done' : 'Now'}</span>
          )}
        </li>
      ))}
    </ol>
  )
}
