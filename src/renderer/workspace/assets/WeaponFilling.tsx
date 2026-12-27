import { useRef, useState } from 'react'
import type { ExportPreview, WeaponFills } from '../../../shared/exportPreview'
import './weaponFilling.css'

type Motions = NonNullable<ExportPreview['weaponless']>

export function WeaponFilling({ motions, disabled, save }: {
  motions: Motions; disabled: boolean; save: (changes: WeaponFills) => Promise<void>
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [motion, select] = useState(0)
  const [frame, seek] = useState(0)
  const [paint, setPaint] = useState('')
  const [history, setHistory] = useState<WeaponFills[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const ready = motions.filter(m => m.cuts.length)
  const missing = motions.filter(m => !m.cuts.length).map(m => m.name)
  const cuts = ready[motion]?.cuts
  const cut = cuts?.[frame]
  const edits = history.at(-1) ?? {}
  const fills = cut && (edits[cut.key] ?? cut.fills)
  const jump = (m: number, f: number) => { select(m); seek(f); setPaint('') }
  function toggle(n: number) {
    const next = { ...fills }
    const color = paint || cut.holes[n]
    if (next[n] && (!paint || next[n] === color)) delete next[n]
    else next[n] = color
    setHistory([...history, { ...edits, [cut.key]: next }])
  }
  async function apply() {
    setBusy(true)
    try {
      await save(edits)
      dialog.current?.close()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }
  return <section>
    <h3>무기 바꾸기</h3>
    {cut && <button className="ws-btn" type="button" disabled={disabled} onClick={() => dialog.current?.showModal()}>
      원래 무기를 뺀 몸 확인 · 빈칸 채우기
    </button>}
    {!!missing.length && <p className="hint hint-warn">원래 무기가 함께 보임 · {missing.join(', ')}의 컷별 레이어가 부족합니다.</p>}
    {cut && <dialog ref={dialog} className="weapon-fill" aria-label="무기를 뺀 몸" onCancel={e => { if (busy) e.preventDefault() }}
      onClose={() => { setHistory([]); setError(''); setPaint('') }}>
      <header><strong>무기를 뺀 몸</strong>
        {ready.map((m, i) => <button key={m.name} type="button" aria-pressed={motion === i} onClick={() => jump(i, 0)}>{m.name}</button>)}
      </header>
      <div className="weapon-fill-content">
        <div className="weapon-fill-grid" style={{ aspectRatio: `${cut.width} / ${cut.height}` }}>
          <img src={cut.picture} alt="무기를 뺀 모습" />
          {Object.entries(cut.holes).map(([i, color]) => {
            const n = +i, x = n % cut.width, y = Math.floor(n / cut.width)
            return <button type="button" key={i} data-cell={i} aria-pressed={!!fills[n]} onClick={() => toggle(n)}
              title={`(${x}, ${y}) · 옆 색 ${color}`} style={{ left: x * 100 / cut.width + '%', top: y * 100 / cut.height + '%',
                width: 100 / cut.width + '%', height: 100 / cut.height + '%', background: fills[n] || color }} />
          })}
        </div>
        <aside>
          <strong>{ready[motion].name} · {frame + 1} / {cuts.length}컷 ({cut.id})</strong>
          <div>{cuts.map((c, i) => <button type="button" key={c.key} aria-pressed={frame === i} title={c.id} onClick={() => jump(motion, i)}>{i + 1}</button>)}</div>
          <p>빈칸 후보 {Object.keys(cut.holes).length}칸 · 채움 {Object.keys(fills).length}칸</p>
          <p>주황색 테두리 안에 옆 색이 보입니다. 구멍만 눌러 채우세요. 같은 색으로 다시 누르면 비웁니다.</p>
          <strong>이 컷의 색</strong>
          <div>{cut.colors.map(c => <button type="button" key={c} style={{ background: c }} aria-pressed={paint === c}
            title={c} onClick={() => setPaint(c)} />)}</div>
          <div><button type="button" aria-pressed={!paint} onClick={() => setPaint('')}>옆 색 쓰기</button> {paint}</div>
          <p>확정한 그림은 그대로입니다. 게임에서 다른 무기를 들 때만 이 몸을 씁니다.</p>
        </aside>
      </div>
      <footer>
        {error && <span role="alert">{error}</span>}
        <button type="button" disabled={busy || !history.length} onClick={() => setHistory(history.slice(0, -1))}>되돌리기</button>
        <button type="button" disabled={busy} onClick={() => dialog.current?.close()}>취소</button>
        <button type="button" disabled={busy || !history.length} onClick={() => void apply()}>채운 칸 저장</button>
      </footer>
    </dialog>}
  </section>
}
