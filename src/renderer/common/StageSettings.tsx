import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import type { StageSettings, StageSettingsView } from '../../shared/stageSetup'

export type SettingsTab = 'python' | 'ai'

const SettingsContext = createContext<{
  settings: StageSettingsView | null
  error: string | null
  settingsTab: SettingsTab | null
  setSettingsTab: (tab: SettingsTab | null) => void
  reloadSettings: () => void
  saveSettings: (settings: StageSettings) => Promise<StageSettingsView>
} | null>(null)

export function StageSettingsProvider({ children }: { children: ReactNode }): React.JSX.Element {
  const [settings, setSettings] = useState<StageSettingsView | null>(null)
  const [settingsTab, setSettingsTab] = useState<SettingsTab | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [readCount, setReadCount] = useState(0)

  useEffect(() => {
    let live = true
    setError(null)
    void window.aixelStageSetup.getSettings().then(
      (view) => live && setSettings(view),
      () => live && setError('실행 설정 읽기 실패')
    )
    return () => { live = false }
  }, [readCount])

  const saveSettings = async (next: StageSettings): Promise<StageSettingsView> => {
    const saved = await window.aixelStageSetup.setSettings(next)
    setSettings(saved)
    return saved
  }

  return <SettingsContext.Provider value={{ settings, error, saveSettings, settingsTab, setSettingsTab, reloadSettings: () => setReadCount((n) => n + 1) }}>{children}</SettingsContext.Provider>
}

export function useStageSettings() {
  const context = useContext(SettingsContext)
  if (!context) throw new Error('StageSettingsProvider is missing')
  return context
}
