import { createContext } from 'react'
import type { CharacterNavigation } from '../contract'

export const CharacterStageContext = createContext<CharacterNavigation | null>(null)
