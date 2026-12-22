import { useEffect, useState } from 'react'
import type { LayeredRequest, LoopLayer } from '../../shared/layered/types'
import type { PropTemplate, PropTemplateReply } from '../../shared/propTemplates'

/** What the person picked for a prop: one picture, or layers from an empty document or a template. */
export interface PropLayeredChoice {
  layered: boolean
  start: 'empty' | 'template'
  templateId: string | null
}

export const ONE_PICTURE: PropLayeredChoice = { layered: false, start: 'template', templateId: null }

const KIND_WORDS: Record<LoopLayer['body']['kind'], string> = { still: '정지', frames: '컷', scroll: '흐르는 그림', values: '값' }

const layerWords = (layer: LoopLayer): string => `${KIND_WORDS[layer.body.kind]}${layer.blend === 'add' ? ' · 더하기' : ''}${layer.base ? ' · 바탕' : ''}`

/** `layered` of the new prop request, or why it cannot be made yet (m37-layers.md 3-1). */
export function layeredRequestFor(choice: PropLayeredChoice, template: PropTemplate | null, exitFrame: boolean): { layered?: LayeredRequest; why: string | null } {
  if (!choice.layered) return { why: null }
  if (exitFrame) return { why: '문틀 · 한 장 그림만' }
  if (choice.start === 'empty') return { layered: { template: 'empty' }, why: null }
  if (!template) return { why: '템플릿 선택 필요' }
  if (template.builtin) return { layered: { template: template.template }, why: null }
  return { layered: { template: 'empty', own: { id: template.id, name: template.name, layers: template.layers } }, why: null }
}

/** 소품 템플릿 목록과 고른 것. 목록에서 사라진 템플릿은 선택을 풉니다. */
export function usePropTemplates(root: string, choice: PropLayeredChoice, shown: boolean, onGone: () => void) {
  const [list, setList] = useState<PropTemplate[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!shown) return
    let active = true
    void window.aixelPropTemplates.list(root).then((reply) => {
      if (!active) return
      if (!reply.ok) return setError(reply.error)
      setError(null)
      setList(reply.value)
    })
    return () => { active = false }
  }, [root, shown])
  const picked = list?.find((t) => t.id === choice.templateId) ?? null
  const gone = shown && !!list && !!choice.templateId && !picked
  useEffect(() => { if (gone) onGone() }, [gone])
  const act = async (work: Promise<PropTemplateReply<PropTemplate[]>>): Promise<void> => {
    setBusy(true)
    const reply = await work
    setBusy(false)
    if (!reply.ok) return setError(reply.error)
    setError(null)
    setList(reply.value)
  }
  return { list, error, busy, picked, act }
}
type Templates = ReturnType<typeof usePropTemplates>

/** 새 소품 「그림 구성」 띠: 한 장 그림, 빈 레이어, 템플릿. 템플릿은 소품 설정과 바탕 요청을 그 값으로 채웁니다. */
export function PropTemplateStrip({ choice, templates: { list, error }, disabled, open, onPick, onOpen }: {
  choice: PropLayeredChoice
  templates: Templates
  disabled: boolean
  open: boolean
  onPick: (choice: PropLayeredChoice, template: PropTemplate | null) => void
  onOpen: () => void
}): React.JSX.Element {
  return <div className="new-strip" role="group" aria-label="그림 구성">
    <button type="button" aria-pressed={!choice.layered} title="한 장 · 움직임 없음" disabled={disabled} onClick={() => onPick({ ...choice, layered: false, templateId: null }, null)}><b aria-hidden="true">▭</b><span>한 장 그림</span></button>
    <button type="button" aria-pressed={choice.layered && choice.start === 'empty'} title="바탕부터" disabled={disabled}
      onClick={() => onPick({ layered: true, start: 'empty', templateId: null }, null)}><b aria-hidden="true">▱</b><span>빈 레이어</span></button>
    {list === null ? <span>{error ?? '템플릿 읽는 중…'}</span> : <div role="group" aria-label="소품 템플릿">
      {list.map((template) => <button key={template.id} type="button" aria-pressed={choice.layered && template.id === choice.templateId} disabled={disabled}
        title={`레이어 ${template.layers.length}개${template.settings.light ? ' · 빛 켬' : ''} · ${template.builtin ? '기본' : '내가 만듦'}`}
        onClick={() => onPick({ layered: true, start: 'template', templateId: template.id }, template)}><b aria-hidden="true">▤</b><span>{template.name}</span></button>)}
    </div>}
    <button type="button" aria-pressed={open} onClick={onOpen}><b aria-hidden="true">⋯</b><span>템플릿 관리</span></button>
  </div>
}

/** 고른 템플릿의 레이어와, 템플릿 이름과 차례 관리. */
export function PropTemplatePanel({ root, templates: { list, error, busy, picked, act } }: { root: string; templates: Templates }): React.JSX.Element {
  const [name, setName] = useState('')
  useEffect(() => setName(picked?.name ?? ''), [picked?.id, picked?.name])
  const index = picked && list ? list.indexOf(picked) : -1
  return <div className="prop-template-manage" role="group" aria-label="템플릿 관리">
    {picked ? <div role="group" aria-label="고른 템플릿의 레이어 (위가 앞)" className="new-layers">
      <span className="hint">{picked.name} · 레이어 {picked.layers.length}개 · 위가 앞{picked.builtin ? ' · 기본 · 지우기 불가' : ''}</span>
      <ol>{picked.layers.map((layer) => <li key={layer.id}><span className="chip chip-wait">{layerWords(layer)}</span> {layer.name}</li>)}</ol>
    </div> : <p className="hint">아래 띠에서 템플릿을 고르세요.</p>}
    <label className="hint">고른 템플릿 이름
      <input className="input input-sm" aria-label="템플릿 이름" maxLength={40} disabled={!picked} value={name} onChange={(e) => setName(e.target.value)} />
    </label>
    <div className="pill-row">
      <button type="button" className="btn" disabled={busy || !picked || !name.trim() || name.trim() === picked.name}
        onClick={() => picked && void act(window.aixelPropTemplates.rename(root, picked.id, name))}>이름 바꾸기</button>
      <button type="button" className="btn" disabled={busy || !picked || picked.builtin}
        onClick={() => {
          if (picked && window.confirm(`「${picked.name}」 소품 템플릿을 지울까요?`)) void act(window.aixelPropTemplates.remove(root, picked.id))
        }}>지우기</button>
      <button type="button" className="btn" disabled={busy || !picked || index <= 0}
        onClick={() => picked && void act(window.aixelPropTemplates.move(root, picked.id, -1))}>왼쪽으로</button>
      <button type="button" className="btn" disabled={busy || !picked || !list || index >= list.length - 1}
        onClick={() => picked && void act(window.aixelPropTemplates.move(root, picked.id, 1))}>오른쪽으로</button>
      <button type="button" className="btn" disabled={busy} onClick={() => void act(window.aixelPropTemplates.restoreDefaults(root))}>기본 템플릿 되살리기</button>
    </div>
    {error ? <p className="hint hint-warn" role="status">{error}</p> : null}
  </div>
}
