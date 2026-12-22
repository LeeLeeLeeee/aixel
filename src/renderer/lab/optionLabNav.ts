import { createContext } from 'react'

/** Opens 「옵션 확인」 from the settings; null where no library is open. */
export const OptionLabNavContext = createContext<(() => void) | null>(null)
