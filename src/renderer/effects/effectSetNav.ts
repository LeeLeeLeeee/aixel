import { createContext, useContext } from 'react'

/** M33c: how screens inside the library open a skill effect set (App gives it; a set made from a template opens at once). */
export interface EffectSetNav {
  openSet(setId: string): void
  openStartShapes(): void
}

export const EffectSetNavContext = createContext<EffectSetNav | null>(null)

export function useEffectSetNav(): EffectSetNav | null {
  return useContext(EffectSetNavContext)
}
