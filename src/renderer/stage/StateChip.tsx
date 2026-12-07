import type { Chip } from './words'

/** A state word on a colour chip: the word says it, the colour only helps find it. */
export function StateChip({ chip }: { chip: Chip }): React.JSX.Element {
  return <span className={`chip chip-${chip.tone}`}>{chip.text}</span>
}
