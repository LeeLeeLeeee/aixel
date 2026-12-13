import { useCallback, useEffect, useRef, useState } from 'react'
import { usePopClose } from './usePopClose'
import { offSummary, shownOff, withShown, type CheckOffRow, type CheckSettingsView } from '../../shared/checkSettings'

/**
 * M19 검사 켜고 끄기, the screens' side: the asset line's 「검사」 popover, and the one helper every 「이 검사 끄기」 and
 * 되돌리기 goes through. Each press saves at once; the stage is read again after it, so its check rows follow.
 */

type Target = { root: string; assetId: string }

/** Turns one key off or on, from the asset's whole setting read now (a stage's own list leaves out other stages' keys). */
export async function turnCheck(target: Target, key: string, on: boolean): Promise<{ ok: true; view: CheckSettingsView } | { ok: false; error: string }> {
  const read = await window.aixelStages.checkSettings(target)
  if (!read.ok) return read
  const off = on ? read.view.off.filter((item) => item !== key) : [...new Set([...read.view.off, key])]
  return window.aixelStages.setCheckSettings(target, off)
}

/** The line above 확정: what this version will record as turned off (three names at most, so it stays short). */
export function confirmOffWords(rows: readonly CheckOffRow[] | undefined): string {
  if (!rows?.length) return ''
  const names = rows.slice(0, 3).map(({ label }) => label).join(', ')
  return ` 꺼 둔 검사 ${rows.length}개(${names}${rows.length > 3 ? ` 외 ${rows.length - 3}개` : ''})도 이 판에 함께 기록합니다.`
}

/** The library default in this asset's words: the keys its list shows, so a pixel-only default reads as 모두 켬 on 3D. */
function defaultsWords(view: CheckSettingsView, defaultsOff: readonly string[]): string {
  const shown = shownOff(view, defaultsOff)
  if (shown.length) return offSummary(shown)
  return defaultsOff.length ? '이 에셋의 검사는 모두 켬' : '모두 켬'
}

/** Reads the asset's settings again whenever `revision` changes (a row turned off from the check list). */
export function useCheckSettings(target: Target, revision: number): { view: CheckSettingsView | null; error: string | null; set: (view: CheckSettingsView) => void } {
  const [view, setView] = useState<CheckSettingsView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const { root, assetId } = target
  useEffect(() => {
    let live = true
    void window.aixelStages.checkSettings({ root, assetId }).then((r) => {
      if (!live) return
      if (!r.ok) return setError(r.error)
      setError(null)
      setView(r.view)
    })
    return () => {
      live = false
    }
  }, [root, assetId, revision])
  return { view, error, set: setView }
}

/**
 * 「검사: 모두 켬 ▾」 on the asset line. Opens over the screen like 「보낼 때 외곽선」, so nothing below moves; a long list
 * scrolls inside it.
 */
export function CheckSettingsMenu({ target, settings, open, onOpen, outline, onSaved, setMessage }: {
  target: Target
  settings: { view: CheckSettingsView | null; error: string | null; set: (view: CheckSettingsView) => void }
  open: boolean
  onOpen: (open: boolean) => void
  /** The asset has 「외곽선 필수/선택」: that switch decides the outline checks, not this list. */
  outline: boolean
  /** A change saved: read the stages again. */
  onSaved: () => void
  setMessage: (text: string) => void
}): React.JSX.Element {
  const { view, error } = settings
  const [busy, setBusy] = useState(false)
  const box = useRef<HTMLDetailsElement>(null)
  const close = useCallback(() => onOpen(false), [onOpen])
  usePopClose(open, box, close)
  const [defaultsNote, setDefaultsNote] = useState<string | null>(null)
  const save = async (off: string[]): Promise<void> => {
    setBusy(true)
    try {
      const r = await window.aixelStages.setCheckSettings(target, off)
      if (!r.ok) setMessage(`검사 설정을 저장하지 못했습니다: ${r.error}`)
      else {
        settings.set(r.view)
        onSaved()
      }
    } catch (e) {
      setMessage(String(e))
    }
    setBusy(false)
  }
  const saveDefaults = async (): Promise<void> => {
    if (!view) return
    // Only what this list shows; another kind's default (색 덩어리 on a 3D asset) stays as the library has it now.
    const next = withShown(view, view.off, view.defaultsOff ?? [])
    setBusy(true)
    const r = await window.aixelStages.setLibraryCheckDefaults(target.root, next).catch((e: unknown) => ({ ok: false as const, error: String(e) }))
    setBusy(false)
    if (!r.ok) return setMessage(`새 에셋 기본을 저장하지 못했습니다: ${r.error}`)
    settings.set({ ...view, defaultsOff: next })
    setDefaultsNote(`새 에셋 기본을 저장했습니다 · ${defaultsWords(view, next)}`)
  }
  const off = view?.off ?? []
  // M20 11: only the keys this asset's list shows are named; another kind's default stays saved in `off`.
  const shown = view ? shownOff(view) : []
  const summary = !view ? (error ? '읽지 못함' : '읽는 중') : shown.length ? offSummary(shown) : '모두 켬'
  // Compared on what this list shows, like the summary: a hidden difference is not something to match here.
  const shownDefaults = view?.defaultsOff ? shownOff(view, view.defaultsOff) : null
  const sameAsDefaults = !!shownDefaults && shownDefaults.length === shown.length && shownDefaults.every((key) => shown.includes(key))
  return (
    <details className="asset-checks" ref={box} open={open} onToggle={(e) => onOpen(e.currentTarget.open)}>
      <summary className="btn btn-sm">검사: {summary}</summary>
      <div className="asset-checks-pop" aria-label="검사 설정 · 이 에셋만">
        <div className="pop-head">
          <p className="strong">검사 설정 · 이 에셋만</p>
          <button type="button" className="btn btn-sm" onClick={close}>닫기</button>
        </div>
        <p className="hint">끈 검사는 실행하지 않고 할 일에도 넣지 않습니다. 떨어진 점, 둘레와 색이 다른 칸, 색 덩어리를 끄면 정리 단계도 그 칸을 고치지 않습니다. 「외곽선 정리」를 끄면 두 겹 외곽선, 계단 외곽선, 외곽선 틈 메우기를 건너뜁니다.</p>
        {error ? <p className="hint hint-warn">{error}</p> : null}
        {view?.groups.map((group) => {
          const allOff = group.rows.every(({ key }) => off.includes(key))
          return (
            <div key={group.id} className="asset-checks-head">
              <span>{group.label}</span>
              <button type="button" className="btn btn-sm" disabled={busy} aria-label={`${group.label} ${allOff ? '모두 켜기' : '모두 끄기'}`}
                onClick={() => void save(allOff ? off.filter((key) => !group.rows.some((row) => row.key === key)) : [...new Set([...off, ...group.rows.map(({ key }) => key)])])}>
                {allOff ? '모두 켜기' : '모두 끄기'}
              </button>
            </div>
          )
        })}
        {view?.groups.length ? (
          <details className="asset-checks-rules">
            <summary>더 보기 <span className="hint">검사 규칙</span></summary>
            {view.groups.map((group) => (
              <section key={group.id} className="asset-checks-group" aria-label={group.label}>
                <span>{group.label}</span>
                <div className="asset-checks-rows">
                  {group.rows.map((row) => {
                    const on = !off.includes(row.key)
                    return (
                      <label key={row.key} title={row.note}>
                        <input type="checkbox" checked={on} disabled={busy}
                          onChange={(e) => void save(e.currentTarget.checked ? off.filter((key) => key !== row.key) : [...off, row.key])} />
                        <span>{row.label}{on ? '' : ' · 꺼 둠'}{row.note ? ` · ${row.note}` : ''}</span>
                      </label>
                    )
                  })}
                </div>
              </section>
            ))}
          </details>
        ) : null}
        {outline ? <p className="hint">외곽선 검사(외곽선 끊김, 외곽선 뭉침, 외곽선 섞임, 두 칸 외곽선) · 이 줄의 「외곽선 검사」 체크 상자에서 정합니다</p> : null}
        {view?.locked.length ? (
          <details className="asset-checks-locked">
            <summary>끌 수 없는 검사 {view.locked.length}개</summary>
            <ul>
              {view.locked.map((row) => <li key={row.key}><span>{row.label}</span> <span className="hint">· {row.why}</span></li>)}
            </ul>
          </details>
        ) : null}
        <div className="asset-checks-defaults">
          <button type="button" className="btn btn-sm" disabled={busy || !view} onClick={() => void saveDefaults()}>이 설정을 새 에셋 기본으로</button>
          <button type="button" className="btn btn-sm" disabled={busy || !view?.defaultsOff || sameAsDefaults}
            onClick={() => view?.defaultsOff && void save(withShown(view, view.defaultsOff, view.off))}>라이브러리 기본으로 맞추기</button>
        </div>
        <p className="hint">
          {defaultsNote ?? (!view?.defaultsOff ? '라이브러리 기본이 없습니다. 새 에셋은 모든 검사를 켠 채 시작합니다.'
            : `라이브러리 기본: ${defaultsWords(view, view.defaultsOff)}${sameAsDefaults ? ' · 이 에셋과 같음' : ''}`)}
        </p>
      </div>
    </details>
  )
}
