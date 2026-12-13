import { useEffect, useState } from 'react'
import type { AssetRow } from '../../shared/api'
import type { LibraryPalette, PaletteDeleteResult, PaletteColorUsage, PaletteSavePreview } from '../../shared/palettes'
import { TopBar } from '../common/TopBar'
import { fitScale } from '../common/images'

const MAX_COLORS = 256
const MIN_COLORS = 2
const THUMB = { width: 96, height: 64 }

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

export function deleteRefusal(result: Extract<PaletteDeleteResult, { deleted: false }>): string {
  const assets = result.assets.map((a) => `${a.name} ${a.version}판`).join(', ')
  const games = result.profiles.map((p) => `${p.name ?? p.gameId} ${p.version}판`).join(', ')
  return `지울 수 없습니다. 이 팔레트를 쓰는 곳이 있습니다 · ${[assets && `에셋: ${assets}`, games && `게임: ${games}`].filter(Boolean).join(' · ')}`
}

/**
 * M26 「라이브러리 › 팔레트 › 이름」: the colors in order (drag to move, [+] to add), the picked color, the assets that use
 * the palette, and saving. A changed color list saves as the next version after a preview of who is told; a new name
 * alone keeps the version.
 */
export function PaletteEditor({ root, paletteId, assets, onBack, onLibrary }: {
  /** W66 (U2, At1-7): `onBack` goes to the library's 팔레트 tab, `onLibrary` to its assets. */
  root: string; paletteId: string; assets: AssetRow[]; onBack: () => void; onLibrary: () => void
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
  const [busy, setBusy] = useState(false)

  const take = (palette: LibraryPalette): void => {
    setSaved(palette)
    setName(palette.name)
    setColors(palette.colors)
    setPicked(0)
    setText(palette.colors[0] ?? '')
  }
  const readUsage = (): void => {
    void window.aixelPalettes.usage(root, paletteId).then((r) => r.ok ? setUsage(r.value) : setError(r.error))
  }
  useEffect(() => {
    void window.aixelPalettes.read(root, paletteId).then((r) => r.ok ? take(r.value) : setError(r.error))
    readUsage()
  }, [root, paletteId])

  if (!saved) {
    return (
      <div className="app">
        <TopBar crumbs={[{ label: '라이브러리', onClick: onLibrary }, { label: '팔레트', onClick: onBack }, { label: paletteId }]} root={root} />
        <main className="page"><p className="hint">{error ? `팔레트를 읽지 못했습니다 · ${error}` : '팔레트를 읽는 중입니다…'}</p></main>
      </div>
    )
  }

  const colorsChanged = !sameColors(colors, saved.colors)
  const nameChanged = name.trim() !== saved.name
  const current = colors[picked] ?? null
  const typed = fullHex(text)
  const textWhy = typed === null ? '#rrggbb 꼴로 적어 주세요' : typed !== current && colors.includes(typed) ? '이미 팔레트에 있는 색입니다' : null
  // D6: assets that paint the color in an opaque cell (P1 counts them), not request copies that list it (리뷰 4).
  const usingPicked = current ? usage?.colorAssetCounts[current] ?? 0 : 0
  const dirty = colorsChanged || nameChanged
  const saveWhy = busy ? '저장하는 중입니다…'
    : current !== null && typed !== current ? `고른 색의 값을 고쳐 주세요 · ${textWhy ?? ''}`
      : !name.trim() ? '이름을 적어 주세요' : !dirty ? '바뀐 것이 없습니다' : null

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
    setMessage(r.value.version === saved.version ? `저장했습니다 · 판은 ${saved.version}판 그대로입니다.` : `${r.value.version}판으로 저장했습니다.`)
    readUsage()
  }
  const exportGpl = async (): Promise<void> => {
    setError('')
    // The .gpl is made from the saved version; with edits on screen it would hold other colors (리뷰 3).
    if (dirty) return setError('저장하지 않은 고침이 있어 내보내지 않았습니다. .gpl은 저장한 판으로 만들므로 먼저 저장해 주세요.')
    const r = await window.aixelPalettes.exportGpl(root, paletteId)
    if (!r.ok) return setError(r.error)
    if (r.value) setMessage(`.gpl로 내보냈습니다 · ${r.value}`)
  }
  const removePalette = async (): Promise<void> => {
    setError('')
    setMessage('')
    const r = await window.aixelPalettes.remove(root, paletteId)
    if (!r.ok) return setError(r.error)
    if (r.value.deleted) return onBack()
    setError(deleteRefusal(r.value))
  }

  const saveLabel = colorsChanged ? (preview ? `이대로 저장 → ${preview.toVersion}판` : `저장 → ${saved.version + 1}판`) : '저장'
  const note = error || (preview
    ? `${preview.fromVersion}판 → ${preview.toVersion}판, 바뀐 색 ${preview.changedColors}개, 이 팔레트를 쓰는 에셋 ${preview.assetCount}개에 알림이 뜹니다. 한 번 더 누르면 저장합니다.`
    : message || saveWhy || (colorsChanged ? '색을 바꾸면 저장할 때 판이 오릅니다. 이미 만든 에셋의 그림은 바뀌지 않습니다.' : '이름만 바꾸면 판은 그대로입니다.'))
  const rowOf = (assetId: string): AssetRow | undefined => assets.find((a) => a.assetId === assetId)

  return (
    <div className="app">
      <TopBar crumbs={[{ label: '라이브러리', onClick: onLibrary }, { label: '팔레트', onClick: onBack }, { label: saved.name }]} root={root} />
      <main className="page pal-page">
        <div className="page-head">
          <div>
            <h1>{saved.name}</h1>
            <p className="sub">{`${saved.version}판 · ${saved.colors.length}색 · 쓰는 에셋 ${usage?.assets.length ?? '…'} · 게임 ${usage?.profiles.length ?? '…'}`}</p>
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
              <button type="button" className="ed-swatch pal-add" aria-label="색 더하기" title={colors.length >= MAX_COLORS ? `${MAX_COLORS}색까지 넣을 수 있습니다` : '색 더하기'} disabled={colors.length >= MAX_COLORS} onClick={add}>+</button>
            </div>
            <p className="hint">색을 끌어 놓으면 순서가 바뀝니다. 이 순서가 편집기 팔레트의 순서입니다.</p>
          </section>
          <section className="card pal-picked" aria-label="고른 색">
            <h2>고른 색</h2>
            <div className="pal-picked-row">
              <input type="color" aria-label="색 고르기" value={current ?? '#000000'} onChange={(e) => changeText(e.target.value)} />
              <input className="input mono" aria-label="색 값" placeholder="#rrggbb" value={text} onChange={(e) => changeText(e.target.value)} />
            </div>
            <p className="hint why-slot">{text && textWhy ? textWhy : `이 색을 쓰는 에셋 ${usingPicked}개`}</p>
            <button type="button" className="btn" disabled={colors.length <= MIN_COLORS} onClick={remove}>이 색 빼기</button>
            <p className="hint why-slot">{colors.length <= MIN_COLORS ? `팔레트에는 색이 ${MIN_COLORS}개 넘게 있어야 뺄 수 있습니다.` : ' '}</p>
          </section>
        </div>
        </fieldset>
        <section className="card" aria-label="이 팔레트를 쓰는 에셋">
          <h2>이 팔레트를 쓰는 에셋</h2>
          {usage && usage.assets.length === 0 ? <p className="hint">아직 이 팔레트로 만든 에셋이 없습니다.</p> : null}
          <div className="pal-assets">
            {(usage?.assets ?? []).map((a) => {
              const row = rowOf(a.assetId)
              const scale = row?.preview && row.previewSize ? fitScale(row.previewSize, THUMB) : 0
              return (
                <div key={a.assetId} className="pal-asset">
                  <div className="thumb">{row?.preview && row.previewSize ? <img src={row.preview} alt="" width={row.previewSize.width * scale} height={row.previewSize.height * scale} /> : '그림 없음'}</div>
                  <span>{a.name}</span>
                  <span className="hint">{a.version === saved.version ? `${a.version}판 기준` : `${a.version}판 기준 · 지금 ${saved.version}판`}</span>
                </div>
              )
            })}
          </div>
        </section>
        <div className="pal-actions">
          <button type="button" className="btn" disabled={busy} onClick={() => void exportGpl()}>.gpl 내보내기</button>
          <button type="button" className="btn" disabled={busy} onClick={() => void removePalette()}>팔레트 지우기</button>
          <span className="pal-spacer" />
          <button type="button" className="btn" onClick={onBack}>취소</button>
          <button type="button" className="btn-primary pal-save" disabled={saveWhy !== null} onClick={() => void save()}>{saveLabel}</button>
        </div>
        <p className={error ? 'hint hint-warn pal-note' : 'hint pal-note'} role="status">{note}</p>
      </main>
    </div>
  )
}
