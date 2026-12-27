import { useEffect, useState } from 'react'
import type { AssetRow } from '../../shared/api'
import type { PaletteListItem, PaletteListReply, PicturePalette } from '../../shared/palettes'
import { gameLabel } from '../../shared/stages'
import { useFocusCount } from '../useFocus'
import { paletteUseLabel } from './paletteField'
import { deleteRefusal } from './PaletteEditor'

/** A row of the palette's colors, in order, at a fixed width. */
export function ColorStrip({ colors }: { colors: string[] }): React.JSX.Element {
  return (
    <span className="pal-strip" aria-hidden="true">
      {colors.map((hex, i) => <span key={`${hex}-${i}`} style={{ background: hex }} />)}
    </span>
  )
}

export function paletteWords(item: PaletteListItem): string {
  return `${item.version}판 · ${item.colors.length}색 · ${paletteUseLabel(item)} · 게임 ${item.profiles.length}`
}

/**
 * M26 팔레트: the library's palettes (name, vN, colors, who uses them), and making one: an empty palette, a .gpl or JSON
 * file, or the palette an asset was made with.
 */
export function PaletteCard({ root, assets, onOpen, onChanged }: {
  root: string; assets: AssetRow[]; onOpen: (paletteId: string) => void
  /** W66 리뷰 1: a palette was imported or removed, so the new-asset form reads its list again. */
  onChanged: () => void
}): React.JSX.Element {
  const [list, setList] = useState<PaletteListReply | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [name, setName] = useState('')
  const [source, setSource] = useState('')
  const effect = assets.find((row) => row.assetId === source && row.kind === 'effect')
  const [picture, setPicture] = useState<PicturePalette | null>(null)
  const [usedOnly, setUsedOnly] = useState(false)
  /** W66: what an import or a removal did, in the line under the buttons. */
  const [note, setNote] = useState('')
  const [usedBy, setUsedBy] = useState<string | null>(null)
  /** W66 (U3): the palette whose 「지우기」 was pressed once; the second press removes it. */
  const [removing, setRemoving] = useState<string | null>(null)
  const [reread, setReread] = useState(0)
  const focus = useFocusCount()
  useEffect(() => {
    let live = true
    void window.aixelPalettes.list(root).then((r) => {
      if (live) setList(r)
    })
    return () => { live = false }
  }, [root, focus, reread])
  const effectId = effect?.assetId
  useEffect(() => {
    if (!effectId) return
    let live = true
    void window.aixelPalettes.picture(root, effectId).then((r) => {
      if (!live) return
      if (r.ok) setPicture(r.value)
      else setError(r.error)
    })
    return () => { live = false }
  }, [root, effectId])
  const items = list?.ok ? list.value : []
  const unreadable = list?.ok ? list.unreadable ?? [] : []
  const make = (): void => {
    setBusy(true)
    setError('')
    setUsedBy(null)
    void window.aixelPalettes.create(root, name.trim(), source ? { assetId: source, usedOnly: !!effect && usedOnly } : undefined).then((r) => {
      setBusy(false)
      if (r.ok) onOpen(r.value.paletteId)
      else setError(r.error)
    })
  }
  // W66 (U2): an import stays on this tab (the list is read again); the name opens the editor.
  const importFile = (): void => {
    setBusy(true)
    setError('')
    setUsedBy(null)
    setNote('')
    setRemoving(null)
    void window.aixelPalettes.importFile(root).then((r) => {
      setBusy(false)
      if (!r.ok) return setError(r.error)
      if (!r.value) return
      setNote(`「${r.value.name}」 가져옴 · ${r.value.colors.length}색`)
      setReread((n) => n + 1)
      onChanged()
    })
  }
  // W66 (U3): removing takes every version of the palette, so the first press asks and the second removes. A palette in use
  // is not removed; the line says who uses it.
  const remove = (item: PaletteListItem): void => {
    setError('')
    setUsedBy(null)
    setNote('')
    if (item.assetCount > 0 || item.profiles.length > 0) {
      setRemoving(null)
      const games = item.profiles.map((p) => `「${gameLabel(p)}」`).join(', ')
      if (item.assetCount) setUsedBy(item.paletteId)
      return setError(`「${item.name}」 지울 수 없음 · ${[item.assetCount ? `에셋 ${item.assetCount}개 사용 중` : '', games ? `게임 ${games} 사용 중 · game-workbench › 게임 설정 › 게임 팔레트` : ''].filter(Boolean).join(' · ')}`)
    }
    if (removing !== item.paletteId) {
      setRemoving(item.paletteId)
      return setNote(`「${item.name}」 ${item.version}판까지 모두 지움 · 되돌릴 수 없음`)
    }
    setBusy(true)
    setRemoving(null)
    void window.aixelPalettes.remove(root, item.paletteId).then((r) => {
      setBusy(false)
      if (!r.ok) return setError(r.error)
      if (!r.value.deleted) return setError(deleteRefusal(r.value))
      setNote(`「${item.name}」 지움`)
      setReread((n) => n + 1)
      onChanged()
    })
  }
  return (
    <section className="card pal-card" aria-label="팔레트">
      <h2>팔레트</h2>
      <div className="mannequin-group">
        {list === null ? <p className="hint">팔레트 읽는 중…</p> : null}
        {list?.ok === false ? <div className="lib-empty">
          <p className="hint hint-warn" role="status">팔레트 목록 읽기 실패</p>
          <button type="button" className="btn" onClick={() => { setList(null); setReread((n) => n + 1) }}>다시 시도</button>
          <details><summary>오류 상세</summary><p className="hint">{list.error}</p></details>
        </div> : null}
        {unreadable.length > 0 ? <p className="hint hint-warn" role="status">읽지 못한 팔레트 {unreadable.length}개 · {unreadable.join(', ')}</p> : null}
        {list?.ok && items.length === 0 && unreadable.length === 0 ? <p className="hint">팔레트 없음</p> : null}
        {items.map((item) => (
          <div key={item.paletteId} className="mannequin-row pal-row">
            <button type="button" className="name name-link" onClick={() => onOpen(item.paletteId)}>{item.name}</button>
            <ColorStrip colors={item.colors} />
            <span className="hint">{paletteWords(item)}</span>
            <button type="button" className="btn btn-sm pal-remove" disabled={busy} onClick={() => remove(item)}>
              {removing === item.paletteId ? '모든 판 지우기' : '지우기'}
            </button>
          </div>
        ))}
      </div>
      <div className="mannequin-start">
        <input className="input" aria-label="새 팔레트 이름" placeholder="새 팔레트 이름" value={name} onChange={(e) => setName(e.target.value)} />
        <select className="input" aria-label="새 팔레트의 시작" value={source} onChange={(e) => { setSource(e.target.value); setPicture(null); setUsedOnly(false); setError('') }}>
          <option value="">빈 팔레트 · 흑백 2색</option>
          <optgroup label="확정한 에셋의 팔레트">
            {assets.map((a) => <option key={a.assetId} value={a.assetId}>{a.name}</option>)}
          </optgroup>
        </select>
      </div>
      {effect && picture ? <div className="mannequin-start pal-source">
        <button className="btn" type="button" aria-pressed={!usedOnly} onClick={() => setUsedOnly(false)}>전체 {picture.full.length}색</button>
        <button className="btn" type="button" aria-pressed={usedOnly} onClick={() => setUsedOnly(true)}
          disabled={picture.used.length < 2 || picture.used.length > 256}>{picture.frames}컷에 쓴 {picture.used.length}색</button>
        <ColorStrip colors={usedOnly ? picture.used : picture.full} />
        {picture.used.length < 2 || picture.used.length > 256 ? <span className="hint">팔레트는 2~256색</span> : null}
      </div> : null}
      <div className="mannequin-start">
        <button type="button" className="btn" disabled={busy || !name.trim()} onClick={make}>만들기</button>
        <button type="button" className="btn" disabled={busy} onClick={importFile}>가져오기</button>
      </div>
      <p className={error ? 'hint hint-warn why-slot' : 'hint why-slot'} role="status">{error || note || (busy ? '처리 중…' : '가져오기 · .gpl 또는 JSON')}</p>
      {usedBy ? <button type="button" className="btn" onClick={() => onOpen(usedBy)}>쓰는 에셋 보기</button> : null}
    </section>
  )
}
