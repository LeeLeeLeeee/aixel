import { useEffect, useState } from 'react'
import type { LibraryPalette, PaletteColorUsage, PaletteSavePreview, PaletteUsage } from '../../shared/palettes'
import { gameLabel } from '../../shared/stages'
import { LibraryEditorFrame } from './LibraryEditorFrame'
import { useProfileRefresh } from '../useFocus'

const MAX_COLORS = 256
const MIN_COLORS = 2

/** A whole `#rrggbb` (the # may be left out), lower case; a half-typed or short value is not a color yet (리뷰 1). */
const fullHex = (value: string): string | null => {
  const m = /^#?([0-9a-fA-F]{6})$/.exec(value.trim())
  return m ? `#${m[1].toLowerCase()}` : null
}

const sameColors = (a: string[], b: string[]): boolean => a.length === b.length && a.every((hex, i) => hex === b[i])

/** A gray (then any) color the palette does not have yet, for [+]. */
function freshColor(colors: string[]): string {
  for (let step = 0; step < 4096; step++) {
    const v = (0x80 + (step % 2 ? -1 : 1) * Math.ceil(step / 2)) & 0xff
    const hex = step < 256 ? `#${v.toString(16).padStart(2, '0').repeat(3)}` : `#${(step * 2654435761 % 0xffffff).toString(16).padStart(6, '0')}`
    if (!colors.includes(hex)) return hex
  }
  return '#000000'
}

export function deleteRefusal(result: PaletteUsage): string {
  const assets = result.assets.map((a) => `${a.name} ${a.version}판`).join(', ')
  const games = result.profiles.map((p) => `「${gameLabel(p)}」 ${p.version}판`).join(', ')
  return `팔레트 사용 중 · 지울 수 없음 · ${[assets && `쓰는 에셋 · ${assets}`, games && `쓰는 게임 · ${games} · game-workbench › 게임 설정 › 게임 팔레트`].filter(Boolean).join(' · ')}`
}

/**
 * M26 「라이브러리 › 팔레트 › 이름」: the colors in order (drag to move, [+] to add), the picked color, and saving.
 * A changed color list saves as the next version after a preview of who is told; a new name alone keeps the version.
 */
export function PaletteEditor({ root, paletteId, onBack, onLibrary }: {
  /** W66 (U2, At1-7): `onBack` goes to the library's 팔레트 tab, `onLibrary` to its assets. */
  root: string; paletteId: string; onBack: () => void; onLibrary: () => void
}): React.JSX.Element {
  const [saved, setSaved] = useState<LibraryPalette | null>(null)
  const [usage, setUsage] = useState<PaletteColorUsage | null>(null)
  const [name, setName] = useState('')
  const [colors, setColors] = useState<string[]>([])
  const [picked, setPicked] = useState(0)
  const [text, setText] = useState('')
  const [dragFrom, setDragFrom] = useState<number | null>(null)
  const [preview, setPreview] = useState<PaletteSavePreview | null>(null)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [blockedUsage, setBlockedUsage] = useState<PaletteUsage | null>(null)
  const [usageError, setUsageError] = useState('')
  const [busy, setBusy] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [reread, setReread] = useState(0)
  const [usageReads, setUsageReads] = useState(0)
  const [readingUsage, setReadingUsage] = useState(true)
  const profileRefresh = useProfileRefresh(root)

  const take = (palette: LibraryPalette): void => {
    setSaved(palette)
    setName(palette.name)
    setColors(palette.colors)
    setPicked(0)
    setText(palette.colors[0] ?? '')
  }
  useEffect(() => {
    void window.aixelPalettes.read(root, paletteId).then((r) => r.ok ? take(r.value) : setError(r.error))
  }, [root, paletteId, reread])
  useEffect(() => {
    let live = true
    setReadingUsage(true)
    setUsageError('')
    void window.aixelPalettes.usage(root, paletteId).then((r) => {
      if (!live) return
      setReadingUsage(false)
      setUsage(r.ok ? r.value : null)
      if (!r.ok) return setUsageError(r.error)
      const latest = r.value
      setBlockedUsage((blocked) => blocked && (latest.assets.length || latest.profiles.length) ? latest : null)
    })
    return () => { live = false }
  }, [root, paletteId, reread, usageReads, profileRefresh])

  if (!saved) {
    return (
      <LibraryEditorFrame top={{ root, crumbs: [{ label: '라이브러리', onClick: onLibrary }, { label: '팔레트', onClick: onBack }] }}>
        <main className="page lib-empty">
          <p className="hint" role="status">{error ? '팔레트 읽기 실패' : '팔레트 읽는 중…'}</p>
          {error ? <>
            <button type="button" className="btn" onClick={() => { setError(''); setReread((n) => n + 1) }}>다시 시도</button>
            <details><summary>오류 상세</summary><p className="hint">{error}</p></details>
          </> : null}
        </main>
      </LibraryEditorFrame>
    )
  }

  const colorsChanged = !sameColors(colors, saved.colors)
  const nameChanged = name.trim() !== saved.name
  const current = colors[picked] ?? null
  const variants = readingUsage ? [] : usage?.variants ?? []
  const copied = variants.filter(variant => variant.colors.includes(current))
  const typed = fullHex(text)
  const textWhy = typed === null ? '색 값 형식 · #ff8800' : typed !== current && colors.includes(typed) ? '이미 있는 색' : null
  const dirty = colorsChanged || nameChanged
  const hasEdits = dirty || (current !== null && typed !== current)
  const leave = (close: () => void): boolean => {
    if (busy || (hasEdits && !window.confirm('저장하지 않은 팔레트 변경을 버릴까요?'))) return false
    close()
    return true
  }
  const saveWhy = busy ? '저장하는 중…'
    : current !== null && typed !== current ? `고른 색 값 확인 · ${textWhy ?? ''}`
      : !name.trim() ? '이름 필요' : !dirty ? '바뀐 값 없음' : null

  const edit = (next: string[], nextPicked = picked): void => {
    setColors(next)
    setPicked(nextPicked)
    setText(next[nextPicked] ?? '')
    setPreview(null)
    setMessage('')
  }
  const pick = (i: number): void => {
    setPicked(i)
    setText(colors[i])
  }
  const changeText = (value: string): void => {
    setText(value)
    const hex = fullHex(value)
    if (!hex || hex === current || colors.includes(hex)) return
    edit(colors.map((c, i) => (i === picked ? hex : c)))
    setText(value)
  }
  const add = (): void => edit([...colors, freshColor(colors)], colors.length)
  const remove = (): void => edit(colors.filter((_, i) => i !== picked), Math.min(picked, colors.length - 2))
  const move = (from: number, to: number): void => {
    if (from === to) return
    const next = [...colors]
    const [hex] = next.splice(from, 1)
    next.splice(to, 0, hex)
    edit(next, to)
  }

  const save = async (): Promise<void> => {
    const draft = { name: name.trim(), colors }
    setError('')
    setBlockedUsage(null)
    setRemoving(false)
    // A changed color list shows who is told before it saves as the next version; the second press saves.
    if (colorsChanged && !preview) {
      setBusy(true)
      const r = await window.aixelPalettes.previewSave(root, paletteId, draft)
      setBusy(false)
      if (r.ok) setPreview(r.value)
      else setError(r.error)
      return
    }
    setBusy(true)
    const r = await window.aixelPalettes.save(root, paletteId, draft)
    setBusy(false)
    if (!r.ok) return setError(r.error)
    const keep = Math.min(picked, r.value.colors.length - 1)
    take(r.value)
    setPicked(keep)
    setText(r.value.colors[keep])
    setPreview(null)
    setMessage(`${r.value.version}판 저장`)
    setUsageReads((n) => n + 1)
  }
  const exportGpl = async (): Promise<void> => {
    setError('')
    setBlockedUsage(null)
    // The .gpl is made from the saved version; with edits on screen it would hold other colors (리뷰 3).
    if (dirty) return
    const r = await window.aixelPalettes.exportGpl(root, paletteId)
    if (!r.ok) return setError(r.error)
    if (r.value) setMessage(`.gpl 내보냄 · ${r.value}`)
  }
  const removePalette = async (): Promise<void> => {
    setError('')
    setBlockedUsage(null)
    setMessage('')
    if (!removing) {
      if (usage && (usage.assets.length || usage.profiles.length)) {
        setBlockedUsage(usage)
        return
      }
      setRemoving(true)
      return
    }
    setRemoving(false)
    setBusy(true)
    const r = await window.aixelPalettes.remove(root, paletteId)
    setBusy(false)
    if (!r.ok) return setError(r.error)
    if (r.value.deleted) return onBack()
    setBlockedUsage(r.value)
  }

  const saveLabel = colorsChanged ? (preview ? `확정 · ${preview.toVersion}판` : `${saved.version + 1}판 저장`) : '저장'
  const problem = error || (blockedUsage ? deleteRefusal(blockedUsage) : '')
  const note = problem || (removing
    ? `「${saved.name}」 ${saved.version}판까지 모두 지움 · 되돌릴 수 없음`
    : preview
      ? `${preview.fromVersion}판 → ${preview.toVersion}판 · 바뀐 색 ${preview.changedColors}개 · 에셋 ${preview.assetCount}개에 알림 · 그림 그대로`
      : message || saveWhy || (colorsChanged ? '새 판 저장 · 기존 에셋 그림 그대로' : `이름만 저장 · ${saved.version}판 유지`))

  return (
    <LibraryEditorFrame onLeave={leave} top={{ root, crumbs: [
      { label: '라이브러리', onClick: () => leave(onLibrary) }, { label: '팔레트', onClick: () => leave(onBack) }, { label: saved.name }
    ] }}>
      <main className="page pal-page">
        <div className="page-head">
          <div>
            <h1>{saved.name}</h1>
            <p className="sub">{`${saved.version}판 · ${saved.colors.length}색`}</p>
          </div>
        </div>
        {/* 리뷰 2: closed while a save runs, so nothing typed then is replaced by the saved answer. */}
        <fieldset className="pal-fields" disabled={busy}>
        <label className="pal-name">
          <span className="hint">이름</span>
          <input className="input" aria-label="팔레트 이름" value={name} onChange={(e) => { setName(e.target.value); setPreview(null); setMessage('') }} />
        </label>
        <div className="pal-edit">
          <section className="card pal-colors" aria-label="색 목록">
            <h2>{`색 ${colors.length}개`}</h2>
            <div className="ed-swatches pal-swatches">
              {colors.map((hex, i) => (
                <button
                  key={`${hex}-${i}`}
                  type="button"
                  draggable
                  aria-label={hex}
                  aria-pressed={i === picked}
                  className="ed-swatch"
                  style={{ background: hex, boxShadow: i === picked ? '0 0 0 1px #000000, 0 0 0 3px #ffffff' : 'none', opacity: dragFrom === i ? 0.4 : 1 }}
                  onClick={() => pick(i)}
                  onDragStart={(e) => { setDragFrom(i); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(i)) }}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => { e.preventDefault(); const from = Number(e.dataTransfer.getData('text/plain')); setDragFrom(null); if (Number.isInteger(from)) move(from, i) }}
                  onDragEnd={() => setDragFrom(null)}
                />
              ))}
              <button type="button" className="ed-swatch pal-add" aria-label="색 더하기" disabled={colors.length >= MAX_COLORS} onClick={add}>+</button>
            </div>
            <p className="hint">편집기에서 쓰는 색 순서 · 최대 {MAX_COLORS}색</p>
            {variants.length > 0 && <>
              <h2>색을 복사한 변형 {variants.length}개</h2>
              <p>{variants.map(v => `${v.name}(${v.version}판)`).join(' · ')}</p>
              <p className="hint">색을 바꾸면 연결 에셋에만 변경을 알립니다. 기존 그림과 변형에 복사한 색은 그대로입니다.</p>
            </>}
          </section>
          <section className="card pal-picked" aria-label="고른 색">
            <h2>고른 색 <span className="mono">{current}</span></h2>
            <div className="pal-picked-row">
              <input type="color" aria-label="색 고르기" value={current ?? '#000000'} onChange={(e) => changeText(e.target.value)} />
              <input className="input mono" aria-label="색 값" placeholder="#rrggbb" value={text} onChange={(e) => changeText(e.target.value)} />
            </div>
            {text && textWhy ? <p className="hint">{textWhy}</p>
              : current && usage && !readingUsage ? <p className="hint">
                {variants.length ? `연결 에셋 ${usage.colorAssetCounts[current] ?? 0}개 · 색 변형 ${copied.length}개`
                  : `쓰는 에셋 ${usage.colorAssetCounts[current] ?? 0}개`}
              </p> : null}
            {!textWhy && copied.length > 0 && <p className="hint">{copied.map(v => v.name).join(' · ')}</p>}
            <div className="pal-picked-row">
              <button type="button" className="btn btn-sm" disabled={picked === 0} onClick={() => move(picked, picked - 1)}>앞으로</button>
              <button type="button" className="btn btn-sm" disabled={picked === colors.length - 1} onClick={() => move(picked, picked + 1)}>뒤로</button>
              <button type="button" className="btn btn-sm" disabled={colors.length <= MIN_COLORS} onClick={remove}>이 색 빼기</button>
            </div>
            {colors.length <= MIN_COLORS ? <p className="hint">{`최소 ${MIN_COLORS}색`}</p> : null}
          </section>
        </div>
        </fieldset>
        <div className="pal-actions">
          <button type="button" className="btn" disabled={busy || dirty} onClick={() => void exportGpl()}>.gpl 내보내기</button>
          <button type="button" className="btn pal-remove" disabled={busy || readingUsage || hasEdits} onClick={() => void removePalette()}>{removing ? '모든 판 지우기' : '팔레트 지우기'}</button>
          <span className="pal-spacer hint">{dirty ? '저장 먼저' : ''}</span>
          <button type="button" className="btn" onClick={() => leave(onBack)}>취소</button>
          <button type="button" className="btn-primary pal-save" disabled={saveWhy !== null} onClick={() => void save()}>{saveLabel}</button>
        </div>
        <p className={problem ? 'hint hint-warn pal-note' : 'hint pal-note'} role="status">{note}</p>
        {blockedUsage && <div className="pal-retry">
          <button type="button" className="btn" disabled={busy || readingUsage} onClick={() => {
            setRemoving(false)
            setUsageReads((n) => n + 1)
          }}>쓰는 곳 다시 확인</button>
          {usageError ? <p className="hint hint-warn" role="status">{usageError}</p> : null}
        </div>}
      </main>
    </LibraryEditorFrame>
  )
}
