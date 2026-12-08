import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import type { StageSettings, StageSettingsView } from '../../shared/stageSetup'

const SettingsContext = createContext<{
  settings: StageSettingsView | null
  error: string | null
  settingsOpen: boolean
  setSettingsOpen: (open: boolean) => void
  saveSettings: (settings: StageSettings) => Promise<StageSettingsView>
} | null>(null)

export function StageSettingsProvider({ children }: { children: ReactNode }): React.JSX.Element {
  const [settings, setSettings] = useState<StageSettingsView | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    void window.aixelStageSetup.getSettings().then(setSettings, () => setError('실행 설정을 읽지 못했습니다.'))
  }, [])

  const saveSettings = async (next: StageSettings): Promise<StageSettingsView> => {
    const saved = await window.aixelStageSetup.setSettings(next)
    setSettings(saved)
    return saved
  }

  return <SettingsContext.Provider value={{ settings, error, saveSettings, settingsOpen, setSettingsOpen }}>{children}</SettingsContext.Provider>
}

export function useStageSettings() {
  const context = useContext(SettingsContext)
  if (!context) throw new Error('StageSettingsProvider is missing')
  return context
}
