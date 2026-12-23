import { mergeReadChanges } from './readChanges'
import { useContext, useEffect, useState } from 'react'
import { isAssetRun, modelProblem, RUN_TOOLS, RUN_TOOL_LABELS, type RunTool, type RunQueueView, type RunView } from '../../shared/runs'
import { PIXELIZATION_MODELS } from '../../shared/styles'
import { ACCOUNT_TOOLS, pythonModuleProblems, type StagePythonStatus, type StageSettings } from '../../shared/stageSetup'
import { AccountSelect } from './RunChoice'
import { useStageSettings } from './StageSettings'
import icon from '../assets/icon-64.png'
import { RunsMenu } from './RunsMenu'
import { watchRunQueue } from './runQueue'
import { ErrorMenu } from '../errors/ErrorMenu'
import type { LeaveForError } from '../errors/errorNavigation'
import { OptionLabNavContext } from '../lab/optionLabNav'

/** The library's run queue, read again whenever a run changes. */
export function useRunQueue(root: string | null): RunQueueView | null {
  const [snapshot, setSnapshot] = useState<{ root: string; queue: RunQueueView } | null>(null)
  useEffect(() => {
    if (!root) return
    return watchRunQueue(
      () => window.aixelRuns.runQueue(root),
      (read) => window.aixelRuns.onRunChanged(read),
      (queue) => setSnapshot({ root, queue })
    )
  }, [root])
  return snapshot?.root === root ? snapshot.queue : null
}

/** Runs of one asset (newest first), kept up to date from run changes. */
export function useAssetRuns(root: string, assetId: string): RunView[] {
  return useAssetRunsRead(root, assetId).runs
}

/**
 * `read` is false until the asset's saved runs have come: an empty list then says nothing yet.
 * W144: `failed` is set when they could not be read (`read` stays false), with a way to read them again.
 */
export function useAssetRunsRead(root: string, assetId: string): { runs: RunView[]; read: boolean; failed: { error: unknown; again: () => void } | null } {
  const [snapshot, setSnapshot] = useState<{ key: string; runs: RunView[] } | null>(null)
  const [readKey, setReadKey] = useState<string | null>(null)
  const [failure, setFailure] = useState<{ key: string; error: unknown } | null>(null)
  const [attempt, setAttempt] = useState(0)
  const key = JSON.stringify([root, assetId])
  useEffect(() => {
    let live = true
    let changes: Map<string, RunView> | null = new Map()
    const idOf = (run: RunView): string => run.runId
    const sorted = (runs: RunView[]): RunView[] => runs.sort((a, b) => b.number - a.number)
    const off = window.aixelRuns.onRunChanged((run) => {
      // Asset ids are unique; the root may be written another way (resolved path), so only the id is compared.
      if (!isAssetRun(run) || run.target.assetId !== assetId) return
      changes?.set(run.runId, run)
      setSnapshot((previous) => ({
        key, runs: sorted([run, ...(previous?.key === key ? previous.runs.filter((prior) => prior.runId !== run.runId) : [])])
      }))
    })
    void window.aixelRuns.assetRuns(root, assetId).then((list) => {
      if (!live) return
      setSnapshot({ key, runs: sorted(changes ? mergeReadChanges(list, idOf, changes, true) : list) })
      changes = null
      setReadKey(key)
    }, (error: unknown) => {
      changes = null
      if (live) setFailure({ key, error })
    })
    return () => {
      live = false
      off()
    }
  }, [root, assetId, key, attempt])
  const again = (): void => {
    setFailure(null)
    setAttempt((n) => n + 1)
  }
  return { runs: snapshot?.key === key ? snapshot.runs : [], read: readKey === key, failed: failure?.key === key ? { error: failure.error, again } : null }
}

export interface Crumb {
  label: string
  onClick?: () => void
  /** W66g 리뷰 1: the link stays in its place, off, with this reason on hover. */
  disabledWhy?: string | null
}

/** `after`: drawn right after the path (W81 work screen: 「걷기 ▾ · 오른쪽 ▾」). */
export function TopBar({ crumbs, root, children, localWork, after, leaveForError, runDisabledWhy }: {
  crumbs: Crumb[]; root: string | null; children?: React.ReactNode; localWork?: string; after?: React.ReactNode; leaveForError?: LeaveForError; runDisabledWhy?: string
}): React.JSX.Element {
  const queue = useRunQueue(root)
  const { settingsTab, setSettingsTab } = useStageSettings()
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
      {after}
      <div className="top-right">
        <PythonNotice />
        {children}
        <RunsMenu disabledWhy={runDisabledWhy} root={root} queue={queue} localWork={localWork} />
        <ErrorMenu root={root} openSettings={setSettingsTab} leaveForError={leaveForError} />
        <button type="button" className="btn btn-sm" aria-expanded={!!settingsTab} onClick={() => setSettingsTab(settingsTab ? null : 'ai')}>
          설정
        </button>
      </div>
      {settingsTab ? <SettingsPanel onClose={() => setSettingsTab(null)} leaveWhy={runDisabledWhy} /> : null}
    </header>
  )
}

/**
 * M32: a first-time user whose Python lacks Pillow or NumPy is told so on the library and step screens, with the way
 * to 설정. It is read again when the settings change or close (the app installs nothing itself).
 */
function PythonNotice(): React.JSX.Element | null {
  const { settings, settingsTab, setSettingsTab } = useStageSettings()
  const [python, setPython] = useState<StagePythonStatus | null>(null)
  useEffect(() => {
    if (settingsTab) return
    let live = true
    void window.aixelStageSetup.checkPython().then((status) => live && setPython(status), () => undefined)
    return () => { live = false }
  }, [settings?.pythonPath, settings?.pythonAutomatic, settingsTab])
  if (!python || python.ok) return null
  return (
    <button type="button" className="btn btn-sm top-python" title={python.error} onClick={() => setSettingsTab('python')}>
      Python 도구 필요 · 설정 열기
    </button>
  )
}

function pythonStatusText(python: StagePythonStatus | null): string {
  if (!python) return 'Python 검사 중'
  if (python.ok) return `${python.automatic ? '자동으로 찾음' : '사용 가능'} · ${python.version}`
  const problems = pythonModuleProblems(python.missing, python.failedImports)
  return `사용 불가 · ${problems.join(' · ') || python.error}`
}

/** `leaveWhy`: why the screen under it cannot be left now, as for the run list. */
function SettingsPanel({ onClose, leaveWhy }: { onClose: () => void; leaveWhy?: string }): React.JSX.Element {
  const openOptionLab = useContext(OptionLabNavContext)
  const { settings, error, saveSettings, reloadSettings, settingsTab, setSettingsTab } = useStageSettings()
  const [edited, setEdited] = useState<StageSettings | null>(null)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [python, setPython] = useState<StagePythonStatus | null>(null)
  const [copyStatus, setCopyStatus] = useState('')
  const [pythonChecks, setPythonChecks] = useState(0)
  const draft = edited ?? settings
  useEffect(() => {
    let live = true
    void window.aixelStageSetup.checkPython().then(
      (status) => live && setPython(status),
      () => live && setPython({ ok: false, error: 'Python 검사 실패' })
    )
    return () => { live = false }
  }, [pythonChecks])
  const why = draft && (modelProblem(draft.runDefaults.claude.model?.trim() || null) ?? modelProblem(draft.runDefaults.codex.model?.trim() || null) ?? modelProblem(draft.runDefaults.agy?.model?.trim() || null))
  const pythonEdited = draft?.pythonPath !== settings?.pythonPath || draft?.pythonAutomatic !== settings?.pythonAutomatic
  const changed = !!edited && !!settings && (
    pythonEdited || edited.agyDraw !== settings.agyDraw ||
    edited.defaultTool !== settings.defaultTool || edited.runDefaults.agy?.model !== settings.runDefaults.agy?.model ||
    ACCOUNT_TOOLS.some((tool) => edited.runDefaults[tool].account !== settings.runDefaults[tool].account ||
      edited.runDefaults[tool].model !== settings.runDefaults[tool].model)
  )
  const shownPython = pythonEdited ? null : python
  const installCommand = shownPython?.ok === false ? shownPython.installCommand : undefined
  const checkPython = (): void => {
    setPython(null)
    setCopyStatus('')
    setPythonChecks((n) => n + 1)
  }
  const save = async (): Promise<void> => {
    if (!draft) return
    setSaving(true)
    setSaveError(null)
    try {
      await saveSettings(draft)
      setEdited(null)
      checkPython()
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
          <div className="lib-tabs" role="tablist" aria-label="설정 항목">
            <button type="button" className="lib-tab" role="tab" aria-selected={settingsTab === 'ai'} onClick={() => setSettingsTab('ai')}>AI 실행</button>
            <button type="button" className="lib-tab" role="tab" aria-selected={settingsTab === 'python'} onClick={() => setSettingsTab('python')}>그림 처리</button>
          </div>
          <div role="tabpanel" aria-label="그림 처리" hidden={settingsTab !== 'python'}>
            <h3>Python 도구</h3>
            <p className="hint">픽셀·정리 스크립트 · 비우고 저장하면 자동으로 찾습니다.</p>
            <label className="field-label" htmlFor="python-path">
              Python 파일 위치
            </label>
            <input id="python-path" className="input" value={draft.pythonPath} onChange={(e) => setEdited({ ...draft, pythonPath: e.target.value, pythonAutomatic: !e.target.value.trim() })} disabled={saving} />
            <p className="hint" role="status" title={shownPython?.ok === false ? shownPython.error : undefined}>
              {pythonEdited && !saving ? '저장 후 검사' : pythonStatusText(shownPython)}
            </p>
            {installCommand ? <div className="pill-row">
              <code className="hint">{installCommand}</code>
              <button type="button" className="btn btn-sm" onClick={() => {
                void navigator.clipboard.writeText(installCommand).then(() => setCopyStatus('복사함'), () => setCopyStatus('복사 실패'))
              }}>{copyStatus || '설치 명령 복사'}</button>
            </div> : null}
            {shownPython?.ok === false && <button type="button" className="btn btn-sm" disabled={saving} onClick={checkPython}>다시 검사</button>}
          </div>
          <div role="tabpanel" aria-label="AI 실행" hidden={settingsTab !== 'ai'}>
            <label className="check-line">
              <input type="checkbox" checked={draft.agyDraw} onChange={(e) => setEdited({ ...draft, agyDraw: e.target.checked })} disabled={saving} />
              그림 요청에 agy 쓰기
              <span className="hint">끄면 실행 목록에서 숨김</span>
            </label>
            <label className="run-pick">
              <span className="hint">기본 AI</span>
              <select className="input input-sm" value={draft.defaultTool ?? 'codex'} disabled={saving}
                onChange={(e) => setEdited({ ...draft, defaultTool: e.currentTarget.value as RunTool })}>
                {RUN_TOOLS.map((tool) => <option key={tool} value={tool}>{RUN_TOOL_LABELS[tool]}</option>)}
              </select>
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
                  <details>
                    <summary>계정 폴더</summary>
                    <p className="hint">{tool === 'claude' ? '~/.claude · ~/.claude-* · CLAUDE_CONFIG_DIR' : '~/.codex · ~/.codex-* · CODEX_HOME'}</p>
                  </details>
                </fieldset>
              )
            })}
            <fieldset className="settings-tool" disabled={saving}>
              <legend>agy</legend>
              <label className="run-pick">
                <span className="hint">픽셀화 모델</span>
                <input className="input input-sm" placeholder={PIXELIZATION_MODELS.agy} value={draft.runDefaults.agy?.model ?? ''}
                  onChange={(e) => setEdited({ ...draft, runDefaults: { ...draft.runDefaults, agy: { model: e.currentTarget.value || null } } })} />
              </label>
            </fieldset>
          </div>
          {openOptionLab && <div className="pill-row">
            <button type="button" className="btn btn-sm" disabled={!!leaveWhy} title={leaveWhy} onClick={() => { onClose(); openOptionLab() }}>옵션 확인</button>
            <span className="hint">옵션을 바꾸면 요청과 결과가 어떻게 달라지는지 봅니다.</span>
          </div>}
          <div className="settings-foot">
            <span className={why || saveError ? 'hint hint-warn' : 'hint'}>{why ?? saveError ?? (changed ? '저장 전' : '저장됨')}</span>
            <button type="button" className="btn btn-sm" disabled={!changed || !!why || saving} onClick={() => void save()}>
              저장
            </button>
          </div>
        </>
      ) : (
        <div>
          <p className="hint" role="status">{error ?? '설정 읽는 중'}</p>
          {error && <button type="button" className="btn btn-sm" onClick={reloadSettings}>다시 읽기</button>}
        </div>
      )}
    </div>
  )
}
