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

const KIND_WORDS: Record<LoopLayer['body']['kind'], string> = { still: '정지', frames: '프레임', scroll: '흐르는 그림', values: '값' }

const layerWords = (layer: LoopLayer): string => `${KIND_WORDS[layer.body.kind]}${layer.blend === 'add' ? ' · 더하기' : ''}${layer.base ? ' · 바탕' : ''}`

/** `layered` of the new prop request, or why it cannot be made yet (m37-layers.md 3-1). */
export function layeredRequestFor(choice: PropLayeredChoice, template: PropTemplate | null, exitFrame: boolean): { layered?: LayeredRequest; why: string | null } {
  if (!choice.layered) return { why: null }
  if (exitFrame) return { why: '문틀 소품은 레이어로 만들 수 없습니다. 문틀은 「한 장 그림」으로 만듭니다.' }
  if (choice.start === 'empty') return { layered: { template: 'empty' }, why: null }
  if (!template) return { why: '템플릿을 골라 주세요.' }
  if (template.builtin) return { layered: { template: template.template }, why: null }
  return { layered: { template: 'empty', own: { id: template.id, name: template.name, layers: template.layers } }, why: null }
}

/**
 * 새 소품 「그림을 어떻게 만들까요」(시안 v2 새 소품 시작): 한 장 그림 / 레이어로 만들기 → 빈 레이어 문서로 / 템플릿에서 →
 * 템플릿 목록(누른 뒤에만). 템플릿을 고르면 `onTemplate`이 소품 설정과 바탕 요청을 그 값으로 채웁니다. 템플릿 관리는 접어 둡니다.
 */
export function PropLayeredFields({ root, choice, onChange, onTemplate }: {
  root: string
  choice: PropLayeredChoice
  onChange: (choice: PropLayeredChoice) => void
  onTemplate: (template: PropTemplate | null) => void
}): React.JSX.Element {
  const [list, setList] = useState<PropTemplate[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const showList = choice.layered && choice.start === 'template'

  useEffect(() => {
    if (!showList) return
    let active = true
    void window.aixelPropTemplates.list(root).then((reply) => {
      if (!active) return
      if (!reply.ok) return setError(reply.error)
      setError(null)
      setList(reply.value)
    })
    return () => { active = false }
  }, [root, showList])

  const picked = list?.find((t) => t.id === choice.templateId) ?? null
  useEffect(() => setName(picked?.name ?? ''), [picked?.id, picked?.name])
  // The settings follow the picked template; a template gone from the list unpicks it.
  useEffect(() => {
    if (!showList || !list) return
    if (choice.templateId && !picked) onChange({ ...choice, templateId: null })
  }, [showList, list, choice, picked, onChange])

  const pick = (template: PropTemplate): void => {
    onChange({ ...choice, templateId: template.id })
    onTemplate(template)
  }
  const act = async (work: Promise<PropTemplateReply<PropTemplate[]>>): Promise<void> => {
    setBusy(true)
    const reply = await work
    setBusy(false)
    if (!reply.ok) return setError(reply.error)
    setError(null)
    setList(reply.value)
  }
  const index = picked && list ? list.indexOf(picked) : -1

  return (
    <div className="prop-layered">
      <div className="field-label">그림을 어떻게 만들까요</div>
      <div className="pill-row">
        <button type="button" className="pill" aria-pressed={!choice.layered} onClick={() => { onChange({ ...choice, layered: false, templateId: null }); onTemplate(null) }}>한 장 그림</button>
        <button type="button" className="pill" aria-pressed={choice.layered} onClick={() => onChange({ ...choice, layered: true })}>레이어로 만들기</button>
      </div>
      <p className="hint">{choice.layered
        ? '바위 같은 바탕 위에 물줄기, 거품, 물안개를 겹쳐 움직이는 소품. 바탕을 디자인 → 픽셀 → 정리 → 손질로 만든 뒤 레이어 편집으로 넘어갑니다.'
        : '움직이지 않는 소품. 디자인 → 픽셀 → 정리 → 손질 → 마무리. 문틀 소품은 「한 장 그림」으로 만듭니다.'}</p>
      {choice.layered ? <>
        <div className="field-label">어디서 시작할까요</div>
        <div className="pill-row">
          <button type="button" className="pill" aria-pressed={choice.start === 'empty'} onClick={() => { onChange({ ...choice, start: 'empty', templateId: null }); onTemplate(null) }}>빈 레이어 문서로</button>
          <button type="button" className="pill" aria-pressed={choice.start === 'template'} onClick={() => onChange({ ...choice, start: 'template' })}>템플릿에서</button>
        </div>
        <p className="hint">{choice.start === 'empty'
          ? '바탕만 먼저 그리고, 레이어 편집에서 레이어를 하나씩 더합니다.'
          : '레이어 이름, 종류, 순서, 요청 글이 채워진 채로 시작합니다. 그림 칸은 비어 있습니다.'}</p>
      </> : null}
      {showList ? <>
        <div className="field-label">템플릿</div>
        <div className="prop-templates" aria-label="소품 템플릿">
          {list === null ? <p className="hint">{error ?? '읽는 중입니다…'}</p> : list.map((template) => (
            <button key={template.id} type="button" className="pill" aria-pressed={template.id === choice.templateId} onClick={() => pick(template)}>
              <strong>{template.name}</strong>
              <span className="hint">레이어 {template.layers.length}개{template.settings.light ? ' · 빛 켬' : ''} · {template.builtin ? '기본' : '내가 만듦'}</span>
            </button>
          ))}
        </div>
        {picked ? <div className="prop-template-layers" aria-label="고른 템플릿의 레이어 (위가 앞)">
          <span className="hint">{picked.name} · 레이어 {picked.layers.length}개 · 위가 앞</span>
          <ol>{picked.layers.map((layer) => <li key={layer.id}><span className="chip chip-wait">{layerWords(layer)}</span> {layer.name}</li>)}</ol>
        </div> : <p className="hint">템플릿을 누르면 레이어 구성이 여기 나옵니다.</p>}
        {list !== null && error ? <p className="hint hint-warn" role="status">{error}</p> : null}
        {picked?.builtin ? <p className="hint">기본 템플릿은 지울 수 없고 이름만 바꿉니다.</p> : null}
        <details className="prop-template-more">
          <summary>더 보기 <span className="hint">템플릿 관리</span></summary>
          <div className="prop-template-manage" aria-label="템플릿 관리">
            <label className="hint">고른 템플릿 이름
              <input className="input input-sm" aria-label="템플릿 이름" maxLength={40} disabled={!picked} value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <div className="pill-row">
              <button type="button" className="btn btn-sm" disabled={busy || !picked || !name.trim() || name.trim() === picked.name}
                onClick={() => picked && void act(window.aixelPropTemplates.rename(root, picked.id, name))}>이름 바꾸기</button>
              <button type="button" className="btn btn-sm" disabled={busy || !picked || picked.builtin}
                onClick={() => picked && void act(window.aixelPropTemplates.remove(root, picked.id))}>지우기</button>
              <button type="button" className="btn btn-sm" disabled={busy || !picked || index <= 0}
                onClick={() => picked && void act(window.aixelPropTemplates.move(root, picked.id, -1))}>위로</button>
              <button type="button" className="btn btn-sm" disabled={busy || !picked || !list || index >= list.length - 1}
                onClick={() => picked && void act(window.aixelPropTemplates.move(root, picked.id, 1))}>아래로</button>
              <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void act(window.aixelPropTemplates.restoreDefaults(root))}>기본 템플릿 되살리기</button>
            </div>
            {!picked?.builtin ? <p className="hint">내 소품을 템플릿으로: 레이어 편집의 [템플릿으로 저장]. 그림은 빼고 레이어 구성, 값, 요청 글만 저장합니다.</p> : null}
          </div>
        </details>
      </> : null}
    </div>
  )
}
