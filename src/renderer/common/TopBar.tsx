import { useEffect, useState } from 'react'
import { isAssetRun, modelProblem, RUN_TOOL_LABELS, type RunQueueView, type RunView } from '../../shared/runs'
import { ACCOUNT_TOOLS, type StagePythonStatus, type StageSettings } from '../../shared/stageSetup'
import { AccountSelect } from './RunChoice'
import { useStageSettings } from './StageSettings'
import icon from '../assets/icon-64.png'
import { RunsMenu } from './RunsMenu'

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
      if (!isAssetRun(run) || run.target.assetId !== assetId) return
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
  /** W66g 리뷰 1: the link stays in its place, off, with this reason on hover. */
  disabledWhy?: string | null
}

export function TopBar({ crumbs, root, children, localWork }: { crumbs: Crumb[]; root: string | null; children?: React.ReactNode; localWork?: string }): React.JSX.Element {
  const queue = useRunQueue(root)
  const { settingsOpen, setSettingsOpen } = useStageSettings()
  return (
    <header className="top">
      <img src={icon} alt="" width={24} height={24} />
      <span className="brand">aixel</span>
      {crumbs.map((crumb, i) => (
        <span key={`${crumb.label}-${i}`} className="crumb-wrap">
          <span className="crumb-sep">/</span>
          {crumb.onClick ? (
            <button type="button" className="crumb-link" onClick={crumb.onClick} disabled={!!crumb.disabledWhy} title={crumb.disabledWhy ?? undefined}>
              {crumb.label}
            </button>
          ) : (
            <span className="crumb">{crumb.label}</span>
          )}
        </span>
      ))}
      <div className="top-right">
        <PythonNotice />
        {children}
        <RunsMenu root={root} queue={queue} localWork={localWork} />
        <button type="button" className="btn btn-sm" aria-expanded={settingsOpen} onClick={() => setSettingsOpen(!settingsOpen)}>
          설정
        </button>
      </div>
      {settingsOpen ? <SettingsPanel onClose={() => setSettingsOpen(false)} /> : null}
    </header>
  )
}

/**
 * M32: a first-time user whose Python lacks Pillow or NumPy is told so on the library and step screens, with the way
 * to 설정. It is read again when the settings change or close (the app installs nothing itself).
 */
function PythonNotice(): React.JSX.Element | null {
  const { settings, settingsOpen, setSettingsOpen } = useStageSettings()
  const [python, setPython] = useState<StagePythonStatus | null>(null)
  useEffect(() => {
    if (settingsOpen) return
    let live = true
    void window.aixelStageSetup.checkPython().then((status) => live && setPython(status), () => undefined)
    return () => { live = false }
  }, [settings?.pythonPath, settingsOpen])
  if (!python || python.ok) return null
  return (
    <button type="button" className="btn btn-sm top-python" title={python.error} onClick={() => setSettingsOpen(true)}>
      Python 도구 필요 · 설정 열기
    </button>
  )
}

function SettingsPanel({ onClose }: { onClose: () => void }): React.JSX.Element {
  const { settings, error, saveSettings } = useStageSettings()
  const [edited, setEdited] = useState<StageSettings | null>(null)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [python, setPython] = useState<StagePythonStatus | null>(null)
  const draft = edited ?? settings
  useEffect(() => {
    void window.aixelStageSetup.checkPython().then(setPython, () => setPython({ ok: false, error: 'Python 설정을 읽을 수 없습니다.' }))
  }, [])
  const why = draft && (modelProblem(draft.runDefaults.claude.model?.trim() || null) ?? modelProblem(draft.runDefaults.codex.model?.trim() || null))
  const changed = !!edited && !!settings && (
    edited.pythonPath !== settings.pythonPath || edited.agyDraw !== settings.agyDraw ||
    ACCOUNT_TOOLS.some((tool) => edited.runDefaults[tool].account !== settings.runDefaults[tool].account ||
      edited.runDefaults[tool].model !== settings.runDefaults[tool].model)
  )
  const save = async (): Promise<void> => {
    if (!draft) return
    setSaving(true)
    setSaveError(null)
    try {
      await saveSettings(draft)
      setEdited(null)
      setPython(null)
      setPython(await window.aixelStageSetup.checkPython())
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }
  return (
    <div className="settings" role="dialog" aria-label="설정">
      <div className="settings-head">
        <h2>설정</h2>
        <button type="button" className="btn btn-sm" onClick={onClose}>
          닫기
        </button>
      </div>
      {draft && settings ? (
        <>
          <details key={python?.ok === true ? 'ready' : 'check'} open={python?.ok === false}>
            <summary>자세히</summary>
            <label className="field-label" htmlFor="python-path">
              Python 경로 (픽셀, 정리 스크립트)
            </label>
            <input id="python-path" className="input" value={draft.pythonPath} onChange={(e) => setEdited({ ...draft, pythonPath: e.target.value })} disabled={saving} />
            <p className="hint">{python === null ? 'Python을 확인하는 중입니다…' : python.ok ? `쓸 수 있음 · ${python.version}` : `쓸 수 없음 · ${python.error}`}</p>
            {/* W65: where the account folders are looked for, once, here rather than under every tool. */}
            <p className="hint">계정 폴더 찾는 곳 · Claude: ~/.claude, ~/.claude-* (CLAUDE_CONFIG_DIR) · Codex: ~/.codex, ~/.codex-* (CODEX_HOME)</p>
          </details>
          <label className="check-line">
            <input type="checkbox" checked={draft.agyDraw} onChange={(e) => setEdited({ ...draft, agyDraw: e.target.checked })} disabled={saving} />
            그림 요청에 agy 쓰기 (끄면 실행 고르기에서 agy가 빠집니다)
          </label>
          {ACCOUNT_TOOLS.map((tool) => {
            const defaults = draft.runDefaults[tool]
            const update = (values: Partial<typeof defaults>): void =>
              setEdited({ ...draft, runDefaults: { ...draft.runDefaults, [tool]: { ...defaults, ...values } } })
            return (
              <fieldset key={tool} className="settings-tool" disabled={saving}>
                <legend>{RUN_TOOL_LABELS[tool]}</legend>
                <div className="run-choice">
                  <label className="run-pick">
                    <span className="hint">기본 계정</span>
                    <AccountSelect value={defaults.account ?? ''} accounts={settings.accounts[tool]} onChange={(account) => update({ account: account || null })} />
                  </label>
                  <label className="run-pick">
                    <span className="hint">기본 모델</span>
                    <input className="input input-sm" placeholder="CLI 기본 모델" value={defaults.model ?? ''} onChange={(e) => update({ model: e.target.value || null })} />
                  </label>
                </div>
              </fieldset>
            )
          })}
          <div className="settings-foot">
            <span className={why || saveError ? 'hint hint-warn' : 'hint'}>{why ?? saveError ?? (changed ? '바꾼 것이 있습니다' : '저장한 그대로입니다')}</span>
            <button type="button" className="btn btn-sm" disabled={!changed || !!why || saving} onClick={() => void save()}>
              저장
            </button>
          </div>
        </>
      ) : <p className="hint">{error ?? '설정을 읽는 중입니다…'}</p>}
    </div>
  )
}
