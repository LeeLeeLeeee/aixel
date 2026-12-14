import { useEffect, useState } from 'react'
import type { AssetRow } from '../../shared/api'
import type { PaletteListItem, PaletteListReply } from '../../shared/palettes'
import { wordJosa } from '../../shared/korean'
import { useFocusCount } from '../useFocus'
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
  return `${item.version}판 · ${item.colors.length}색 · 쓰는 에셋 ${item.assetCount} · 게임 ${item.profiles.length}`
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
  /** W66: what an import or a removal did, in the line under the buttons. */
  const [note, setNote] = useState('')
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
  const items = list?.ok ? list.value : []
  const unreadable = list?.ok ? list.unreadable ?? [] : []
  const make = (): void => {
    setBusy(true)
    setError('')
    void window.aixelPalettes.create(root, name.trim(), source ? { assetId: source } : undefined).then((r) => {
      setBusy(false)
      if (r.ok) onOpen(r.value.paletteId)
      else setError(r.error)
    })
  }
  // W66 (U2): an import stays on this tab (the list is read again); the name opens the editor.
  const importFile = (): void => {
    setBusy(true)
    setError('')
    setNote('')
    setRemoving(null)
    void window.aixelPalettes.importFile(root).then((r) => {
      setBusy(false)
      if (!r.ok) return setError(r.error)
      if (!r.value) return
      setNote(`「${r.value.name}」${wordJosa(r.value.name, '을', '를')} 가져왔습니다 · ${r.value.colors.length}색. 이름을 누르면 색을 고칩니다.`)
      setReread((n) => n + 1)
      onChanged()
    })
  }
  // W66 (U3): removing takes every version of the palette, so the first press asks and the second removes. A palette in use
  // is not removed; the line says who uses it.
  const remove = (item: PaletteListItem): void => {
    setError('')
    setNote('')
    if (item.assetCount > 0 || item.profiles.length > 0) {
      setRemoving(null)
      // 리뷰 9: the games are named here; the editor lists only the assets.
      const games = item.profiles.map((p) => `「${p.name ?? p.gameId}」`).join(', ')
      return setError(`「${item.name}」${wordJosa(item.name, '은', '는')} 지울 수 없습니다. 이 팔레트를 쓰는 곳: ${[item.assetCount ? `에셋 ${item.assetCount}개` : '', games ? `게임 ${games}` : ''].filter(Boolean).join(', ')}.${item.assetCount ? ' 이름을 누르면 쓰는 에셋이 보입니다.' : ' game-workbench 게임 설정 › 게임 팔레트에서 연결을 바꾸면 지울 수 있습니다.'}`)
    }
    if (removing !== item.paletteId) {
      setRemoving(item.paletteId)
      return setNote(`한 번 더 누르면 「${item.name}」${wordJosa(item.name, '을', '를')} ${item.version}판까지 모두 지웁니다.`)
    }
    setBusy(true)
    setRemoving(null)
    void window.aixelPalettes.remove(root, item.paletteId).then((r) => {
      setBusy(false)
      if (!r.ok) return setError(r.error)
      if (!r.value.deleted) return setError(deleteRefusal(r.value))
      setNote(`「${item.name}」${wordJosa(item.name, '을', '를')} 지웠습니다.`)
      setReread((n) => n + 1)
      onChanged()
    })
  }
  return (
    <section className="card pal-card" aria-label="팔레트">
      <h2>팔레트</h2>
      <p className="hint">에셋이 쓰는 색 목록입니다. 색을 고쳐 저장하면 판이 오르고, 이미 만든 에셋에는 알림만 뜹니다.</p>
      <div className="mannequin-group">
        {list === null ? <p className="hint">읽는 중입니다…</p> : null}
        {list?.ok === false ? <p className="hint hint-warn">{list.error}</p> : null}
        {unreadable.length > 0 ? <p className="hint hint-warn" role="status">읽지 못한 팔레트 {unreadable.length}개 · {unreadable.join(', ')}</p> : null}
        {list?.ok && items.length === 0 && unreadable.length === 0 ? <p className="hint">아직 팔레트가 없습니다. 아래에서 만들거나 .gpl 파일을 가져옵니다.</p> : null}
        {items.map((item) => (
          <div key={item.paletteId} className="mannequin-row pal-row">
            <button type="button" className="name name-link" onClick={() => onOpen(item.paletteId)}>{item.name}</button>
            <ColorStrip colors={item.colors} />
            <span className="hint">{paletteWords(item)}</span>
            <button type="button" className="btn btn-sm pal-remove" disabled={busy} onClick={() => remove(item)}>
              {removing === item.paletteId ? '한 번 더 눌러 지우기' : '지우기'}
            </button>
          </div>
        ))}
      </div>
      <div className="mannequin-start">
        <input className="input" aria-label="새 팔레트 이름" placeholder="새 팔레트 이름" value={name} onChange={(e) => setName(e.target.value)} />
        <select className="input" aria-label="새 팔레트의 시작" value={source} onChange={(e) => setSource(e.target.value)}>
          <option value="">빈 팔레트 · 흑백 2색에서 시작</option>
          <optgroup label="확정한 에셋의 팔레트">
            {assets.map((a) => <option key={a.assetId} value={a.assetId}>{a.name}</option>)}
          </optgroup>
        </select>
      </div>
      <div className="mannequin-start">
        <button type="button" className="btn" disabled={busy || !name.trim()} onClick={make}>만들기</button>
        <button type="button" className="btn" disabled={busy} onClick={importFile}>가져오기</button>
      </div>
      <p className={error ? 'hint hint-warn why-slot' : 'hint why-slot'} role="status">{error || note || (busy ? '읽는 중입니다…' : !name.trim() ? '이름을 적으면 만들 수 있습니다. 가져오기는 .gpl이나 JSON 파일에서 이름과 색을 읽습니다.' : '만들면 편집 화면이 열립니다.')}</p>
    </section>
  )
}
