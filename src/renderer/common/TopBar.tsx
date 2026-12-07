import { useEffect, useState } from 'react'
import type { RunQueueView, RunView } from '../../shared/runs'
import type { StagePythonStatus, StageSettings } from '../../shared/stageSetup'
import icon from '../assets/icon-64.png'
import { queueText } from '../stage/words'

/** The library's run queue, read again whenever a run changes. */
export function useRunQueue(root: string | null): RunQueueView | null {
  const [queue, setQueue] = useState<RunQueueView | null>(null)
  useEffect(() => {
    if (!root) return
    let live = true
    const read = (): void => {
      void window.aixelRuns.runQueue(root).then((q) => live && setQueue(q), () => undefined)
    }
    read()
    const off = window.aixelRuns.onRunChanged(read)
    return () => {
      live = false
      off()
    }
  }, [root])
  return root ? queue : null
}

/** Runs of one asset (newest first), kept up to date from run changes. */
export function useAssetRuns(root: string, assetId: string): RunView[] {
  const [runs, setRuns] = useState<RunView[]>([])
  useEffect(() => {
    let live = true
    void window.aixelRuns.assetRuns(root, assetId).then((list) => live && setRuns(list), () => undefined)
    const off = window.aixelRuns.onRunChanged((run) => {
      // Asset ids are unique; the root may be written another way (resolved path), so only the id is compared.
      if (run.target.assetId !== assetId) return
      setRuns((list) => [run, ...list.filter((r) => r.runId !== run.runId)].sort((a, b) => b.number - a.number))
    })
    return () => {
      live = false
      off()
    }
  }, [root, assetId])
  return runs
}

export interface Crumb {
  label: string
  onClick?: () => void
}

export function TopBar({ crumbs, root, children }: { crumbs: Crumb[]; root: string | null; children?: React.ReactNode }): React.JSX.Element {
  const queue = useRunQueue(root)
  const [settings, setSettings] = useState(false)
  return (
    <header className="top">
      <img src={icon} alt="" width={24} height={24} />
      <span className="brand">aixel</span>
      {crumbs.map((crumb, i) => (
        <span key={`${crumb.label}-${i}`} className="crumb-wrap">
          <span className="crumb-sep">/</span>
          {crumb.onClick ? (
            <button type="button" className="crumb-link" onClick={crumb.onClick}>
              {crumb.label}
            </button>
          ) : (
            <span className="crumb">{crumb.label}</span>
          )}
        </span>
      ))}
      <div className="top-right">
        {children}
        <span className="top-runs">{queue ? queueText(queue.running.length, queue.waiting.length) : ''}</span>
        <button type="button" className="btn btn-sm" aria-expanded={settings} onClick={() => setSettings(!settings)}>
          설정
        </button>
      </div>
      {settings ? <SettingsPanel onClose={() => setSettings(false)} /> : null}
    </header>
  )
}

function SettingsPanel({ onClose }: { onClose: () => void }): React.JSX.Element {
  const [saved, setSaved] = useState<StageSettings | null>(null)
  const [path, setPath] = useState('')
  const [agy, setAgy] = useState(false)
  const [python, setPython] = useState<StagePythonStatus | null>(null)
  useEffect(() => {
    void window.aixelStageSetup.getSettings().then((s) => {
      setSaved(s)
      setPath(s.pythonPath)
      setAgy(s.agyDesign)
    })
    void window.aixelStageSetup.checkPython().then(setPython)
  }, [])
  const changed = saved !== null && (path !== saved.pythonPath || agy !== saved.agyDesign)
  const save = async (): Promise<void> => {
    const next = await window.aixelStageSetup.setSettings({ pythonPath: path, agyDesign: agy })
    setSaved(next)
    setPath(next.pythonPath)
    setPython(null)
    setPython(await window.aixelStageSetup.checkPython())
  }
  return (
    <div className="settings" role="dialog" aria-label="설정">
      <div className="settings-head">
        <h2>설정</h2>
        <button type="button" className="btn btn-sm" onClick={onClose}>
          닫기
        </button>
      </div>
      <label className="field-label" htmlFor="python-path">
        Python 경로 (02 픽셀, 03 정리 스크립트)
      </label>
      <input id="python-path" className="input" value={path} onChange={(e) => setPath(e.target.value)} />
      <p className="hint">{python === null ? 'Python을 확인하는 중입니다…' : python.ok ? `쓸 수 있음 · ${python.version}` : `쓸 수 없음 · ${python.error}`}</p>
      <label className="check-line">
        <input type="checkbox" checked={agy} onChange={(e) => setAgy(e.target.checked)} />
        01 디자인 시안을 agy로도 받기
      </label>
      <div className="settings-foot">
        <span className="hint">{changed ? '바꾼 것이 있습니다' : '저장한 그대로입니다'}</span>
        <button type="button" className="btn btn-sm" disabled={!changed} onClick={() => void save()}>
          저장
        </button>
      </div>
    </div>
  )
}
