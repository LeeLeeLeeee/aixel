import { useEffect, useMemo, useState } from 'react'
import { STYLE_LABEL } from '../../shared/effects/params'
import type { EffectStyle } from '../../shared/effects/types'
import type { StartShape, StartShapeReply } from '../../shared/startShapes'
import { TopBar } from '../common/TopBar'
import { EffectThumb } from './EffectThumb'
import { valueStageEffect } from './valueStageEffect'
import './effectSet.css'

/** 경로 선 층(M33e)은 시작 모양 이름표에 없어 따로 적습니다. */
const styleLabel = (style: EffectStyle | 'stroke'): string => style === 'stroke' ? '경로 선' : STYLE_LABEL[style]

const who = (s: StartShape): string => s.builtin ? '기본' : '내가 만듦'

function source(s: StartShape): string {
  if (s.builtin) return '앱이 준 시작 모양 · 이름 바꾸기와 지우기는 꺼져 있습니다. 복제해서 고칩니다'
  if (s.from) return `${s.from.name}${s.from.version ? ` 판 ${s.from.version}` : ' 작업본'}에서 저장`
  return s.copiedFrom ? `${s.copiedFrom}에서 복제` : '내가 만듦'
}

/**
 * 시작 모양 관리(시안 StartShapes 판): 값으로 만드는 이펙트의 시작점 목록. 목록 순서가 새 이펙트 화면에 나오는 순서입니다.
 * 고른 줄은 글자 「← 고름」으로 보이고, 오른쪽 칸 자리는 고르기 전에도 잡아 둡니다.
 */
export function StartShapesScreen({ root, onBack }: { root: string; onBack: () => void }): React.JSX.Element {
  const [list, setList] = useState<StartShape[] | null>(null)
  const [picked, setPicked] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    void window.aixelStartShapes.list(root).then((r) => r.ok ? setList(r.value) : setError(r.error))
  }, [root])
  const shape = list?.find((s) => s.id === picked) ?? null
  useEffect(() => setName(shape?.name ?? ''), [shape?.id, shape?.name])
  const effects = useMemo(() => new Map((list ?? []).map((s) => [s.id, valueStageEffect({ version: 2, id: 'shape', name: s.name, description: '', layers: s.layers })])), [list])

  const act = async (work: Promise<StartShapeReply<StartShape[]>>): Promise<void> => {
    setBusy(true)
    const r = await work
    setBusy(false)
    if (!r.ok) return setError(r.error)
    setError(null)
    setList(r.value)
    if (picked && !r.value.some((s) => s.id === picked)) setPicked(null)
  }
  const duplicate = async (id: string): Promise<void> => {
    setBusy(true)
    const r = await window.aixelStartShapes.duplicate(root, id)
    setBusy(false)
    if (!r.ok) return setError(r.error)
    setError(null)
    setList(r.value.list)
    setPicked(r.value.id)
  }
  const index = shape && list ? list.indexOf(shape) : -1

  return (
    <div className="app">
      <TopBar crumbs={[{ label: '라이브러리', onClick: onBack }, { label: '시작 모양' }]} root={root}>
        <span className="hint">값으로 만드는 이펙트의 시작점</span>
      </TopBar>
      <main className="start-shapes-main">
        <section className="card start-shapes-list" aria-label="시작 모양 목록">
          <div className="value-candidate-row">
            <h2 style={{ flex: 1 }}>시작 모양</h2>
            <span className="hint">{list ? `기본 ${list.filter((s) => s.builtin).length} · 내가 만듦 ${list.filter((s) => !s.builtin).length}` : ''}</span>
          </div>
          <p className="hint">「새 이펙트 → 값으로 만들기」에 이 순서대로 나옵니다.</p>
          {list === null ? <p className="hint">{error ?? '읽는 중입니다…'}</p> : null}
          {(list ?? []).map((s, i) => (
            <button key={s.id} type="button" className="start-shape-row" aria-pressed={picked === s.id} onClick={() => setPicked(s.id)}>
              <EffectThumb effect={effects.get(s.id) ?? null} width={48} height={40} label={s.name} paused />
              <span className="name"><strong>{i + 1} {s.name}</strong>{picked === s.id ? ' ← 고름' : ''}<br />
                <span className="hint">층 {s.layers.length}개{s.layers.length > 1 || (s.layers[0] ? styleLabel(s.layers[0].style) : '') !== s.name ? ` · ${s.layers.map((l) => styleLabel(l.style)).join(' · ')}` : ''}</span></span>
              <span className={`chip ${s.builtin ? 'chip-wait' : 'chip-mine'}`}>{who(s)}</span>
            </button>
          ))}
        </section>
        <div className="start-shapes-side">
          <section className="card" aria-label="고른 시작 모양">
            <h2>고른 시작 모양</h2>
            <div className="start-shape-pick">
              <EffectThumb effect={shape ? effects.get(shape.id) ?? null : null} width={88} height={88} label={shape?.name ?? '고른 것 없음'} empty="왼쪽에서 고름" />
              <div className="start-shape-pick-fields">
                <label className="hint">이름
                  <input className="input" aria-label="시작 모양 이름" disabled={!shape || shape.builtin} value={name} onChange={(e) => setName(e.target.value)} />
                </label>
                <span className="hint">{shape ? `${who(shape)} · ${source(shape)}` : '줄을 고르면 이름 바꾸기, 위로, 아래로, 복제, 지우기를 합니다'}</span>
                <strong>{shape ? `층 ${shape.layers.length}개 · ${shape.layers.map((l) => styleLabel(l.style)).join(', ')}` : ''}</strong>
              </div>
            </div>
            <div className="effect-phase-actions">
              <button type="button" className="btn" disabled={busy || !shape || shape.builtin || !name.trim() || name.trim() === shape.name}
                onClick={() => shape && void act(window.aixelStartShapes.rename(root, shape.id, name))}>이름 바꾸기</button>
              <button type="button" className="btn" disabled={busy || !shape || index <= 0} onClick={() => shape && void act(window.aixelStartShapes.move(root, shape.id, -1))}>위로</button>
              <button type="button" className="btn" disabled={busy || !shape || !list || index >= list.length - 1} onClick={() => shape && void act(window.aixelStartShapes.move(root, shape.id, 1))}>아래로</button>
              <button type="button" className="btn" disabled={busy || !shape} onClick={() => shape && void duplicate(shape.id)}>복제</button>
              <button type="button" className="btn" disabled={busy || !shape || shape.builtin} onClick={() => shape && void act(window.aixelStartShapes.remove(root, shape.id))}>지우기</button>
            </div>
            <p className="hint" role="status">{error ?? (shape?.builtin ? '기본은 지우지 못합니다. 복제하면 「내가 만듦」으로 바로 아래에 들어갑니다.' : '')}</p>
          </section>
          <section className="card" aria-label="시작 모양으로 저장">
            <h2>시작 모양으로 저장</h2>
            <p>값 편집기 위쪽 줄의 [시작 모양으로 저장]을 누르면 지금 이펙트의 층, 값, 곡선, 색이 목록 맨 아래에 「내가 만듦」으로 들어갑니다. 숨긴 층은 빼고 저장합니다.</p>
            <p className="hint">저장한 뒤 원래 이펙트를 고쳐도 시작 모양은 그대로입니다. 게임에는 보내지 않습니다.</p>
          </section>
        </div>
      </main>
    </div>
  )
}
