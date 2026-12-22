import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  LAB_EXAMPLES, labDifferences, labSentences, type LabPair, type LabPicture, type LabPixels, type LabPixelSettings, type LabPixelView,
  type LabReply, type LabRequest, type LabRequestSettings, type LabRequestView, type LabRun, type LabSentence
} from '../../shared/optionLab'
import { pixelSizeProblem } from '../../shared/pixelSize'
import { RUN_TOOL_LABELS, RUN_TOOLS } from '../../shared/runs'
import type { LibraryDesign, LibraryDesignPick } from '../../shared/stageSetup'
import type { PixelizationSize } from '../../shared/styles'
import { useStageSettings } from '../common/StageSettings'
import { TopBar } from '../common/TopBar'
import { LAST_PROFILE_KEY } from '../library/NewAssetScreen'
import { pixelEffectWords, pixelOptions, requestEffectWords, requestOptions, type LabLibrary, type LabOption } from './labOptions'
import './optionLab.css'

const SIDES = [['now', '지금 설정'], ['compare', '견줄 설정']] as const
type Side = typeof SIDES[number][0]

const PIXELS: LabPixelSettings = {
  size: { width: 64, height: 64, characterHeight: 48 }, draftMethod: 'area', palette: null,
  outline: { mode: 'keep' }, dithering: 'off', edgeMidtones: false,
  mix: 'off', mixWidth: 2, finishOutline: false, shade: false, antialias: false
}
const SIZE_FIELDS = [['width', '가로'], ['height', '세로'], ['characterHeight', '키']] as const
const RESULT_DELAY_MS = 250

/** The newest answer. The one before it stays in view while the next is made. */
function useLatest<T>(ask: (() => Promise<LabReply<T>>) | null): { value: T | null; error: string | null; busy: boolean } {
  const [state, setState] = useState<{ value: T | null; error: string | null; busy: boolean }>({ value: null, error: null, busy: true })
  useEffect(() => {
    if (!ask) return
    let live = true
    setState((last) => ({ ...last, busy: true }))
    const timer = setTimeout(() => {
      void ask().then(
        (reply) => { if (live) setState((last) => reply.ok ? { value: reply.value, error: null, busy: false } : { ...last, error: reply.error, busy: false }) },
        (error: unknown) => { if (live) setState((last) => ({ ...last, error: String(error), busy: false })) }
      )
    }, RESULT_DELAY_MS)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [ask])
  return state
}

const indexOfValue = <T,>({ key, values }: LabOption<T>, settings: T): number =>
  values.findIndex(({ value }) => JSON.stringify(value) === JSON.stringify(settings[key]))

function OptionRows<T extends object>({ options, pair, onChange }: { options: LabOption<T>[]; pair: LabPair<T>; onChange: (pair: LabPair<T>) => void }) {
  const different = labDifferences(pair)
  return options.map((option) => <div key={String(option.key)} className="lab-row" data-different={different.includes(option.key)}>
    <span className="lab-name">{option.label}</span>
    {SIDES.map(([side, name]) => <select key={side} className="input input-sm" aria-label={`${option.label} · ${name}`} value={indexOfValue(option, pair[side])}
      onChange={(event) => onChange({ ...pair, [side]: { ...pair[side], [option.key]: option.values[Number(event.currentTarget.value)].value } })}>
      {option.values.map(({ label }, i) => <option key={i} value={i}>{label}</option>)}
    </select>)}
  </div>)
}

function SizeRow({ pair, onChange }: { pair: LabPair<LabPixelSettings>; onChange: (pair: LabPair<LabPixelSettings>) => void }) {
  const change = (side: Side, field: keyof PixelizationSize, value: string): void => {
    if (/^\d{0,3}$/.test(value)) onChange({ ...pair, [side]: { ...pair[side], size: { ...pair[side].size, [field]: Number(value) } } })
  }
  return SIZE_FIELDS.map(([field, label]) => <div key={field} className="lab-row" data-different={pair.now.size[field] !== pair.compare.size[field]}>
    <span className="lab-name">{field === 'characterHeight' ? '캐릭터 키' : `캔버스 ${label}`}</span>
    {SIDES.map(([side, name]) => <input key={side} className="input input-sm" inputMode="numeric" aria-label={`${label} · ${name}`}
      value={pair[side].size[field] || ''} onChange={(event) => change(side, field, event.currentTarget.value)} />)}
  </div>)
}

function runWords({ tool, model, effort }: LabRun): string {
  return [RUN_TOOL_LABELS[tool], model ?? 'CLI 기본 모델', effort ? `추론 강도 ${effort}` : '추론 강도 전달 안 함'].join(' · ')
}

function RequestText({ sentences, label }: { sentences: LabSentence[]; label: string }) {
  const box = useRef<HTMLPreElement>(null)
  useEffect(() => {
    const first = box.current?.querySelector('mark')
    if (box.current && first) box.current.scrollTop = Math.max(0, first.offsetTop - 40)
  }, [sentences])
  return <pre ref={box} className="lab-text" aria-label={label} tabIndex={0}>
    {sentences.map(({ text, changed }, i) => changed ? <mark key={i}>{text}</mark> : text)}
  </pre>
}

function RequestResult({ request, sentences, name }: { request: LabRequest; sentences: LabSentence[]; name: string }) {
  return <section className="lab-result" aria-label={`${name} 결과`}>
    <h2>{name}</h2>
    <p className="hint">{runWords(request)}</p>
    <div className="lab-pictures" aria-label={`${name}의 참고 그림`}>
      {request.images.map(({ name: title, url }, i) => <figure key={i}><img src={url} alt={title} /><figcaption title={title}>{title}</figcaption></figure>)}
      {!request.images.length && <p className="hint">함께 보내는 참고 그림 없음</p>}
    </div>
    {request.notice && <p className="hint hint-warn">{request.notice}</p>}
    <RequestText sentences={sentences} label={`${name}의 요청 글`} />
  </section>
}

function PixelResult({ pixels, marks, name }: { pixels: LabPixels; marks: string | null; name: string }) {
  const { url, width, height, colors, mixed, finished } = pixels
  return <section className="lab-result" aria-label={`${name} 결과`}>
    <h2>{name}</h2>
    <p className="hint">{[`${width}×${height}px`, `${colors}색`, mixed && `두 색 섞기 ${mixed}칸`, finished && `덧그리기 ${finished}칸`].filter(Boolean).join(' · ')}</p>
    <div className="lab-board">
      <div style={{ aspectRatio: `${width} / ${height}` }}>
        <img src={url} alt={`${name}의 픽셀 그림`} />
        {marks && <img src={marks} alt="" className="lab-marks" />}
      </div>
    </div>
  </section>
}

function Why({ rows, same }: { rows: { label: string; from: string; to: string; sent: boolean; text: string }[]; same: boolean }) {
  return <section className="lab-why" aria-label="까닭">
    <h2>까닭</h2>
    {same ? <p className="hint">두 설정이 같습니다. 왼쪽에서 옵션 하나를 바꿔 보세요.</p> : <ul>
      {rows.map(({ label, from, to, sent, text }) => <li key={label}>
        <strong>{label}</strong><span>{from} → {to}</span><span className={sent ? 'lab-sent' : 'lab-unsent'}>{text}</span>
      </li>)}
    </ul>}
  </section>
}

function Status({ busy, error, children }: { busy: boolean; error: string | null; children?: ReactNode }) {
  return <p className={error ? 'hint hint-warn' : 'hint'} role="status">{error ?? (busy ? '계산하는 중' : children)}</p>
}

/** Rows of 까닭, from the settings the shown result was made with. */
function whyRows<T extends object, E extends { key: keyof T }>(options: LabOption<T>[], pair: LabPair<T>, effects: E[], words: (effect: E) => { sent: boolean; text: string }) {
  return effects.flatMap((effect) => {
    const option = options.find(({ key }) => key === effect.key)
    const label = (settings: T): string => option?.values[indexOfValue(option, settings)]?.label ?? ''
    return option ? [{ label: option.label, from: label(pair.now), to: label(pair.compare), ...words(effect) }] : []
  })
}

function RequestLab({ root, library, first }: { root: string; library: LabLibrary; first: LabRequestSettings }) {
  const [pair, setPair] = useState<LabPair<LabRequestSettings>>({ now: first, compare: { ...first, pose: 'down' } })
  const [words, setWords] = useState('붉은 망토를 두른 기사')
  const options = useMemo(() => requestOptions(library), [library])
  const ask = useMemo(() => async (): Promise<LabReply<{ view: LabRequestView; pair: typeof pair }>> => {
    const reply = await window.aixelOptionLab.request(root, words, pair)
    return reply.ok ? { ok: true, value: { view: reply.value, pair } } : reply
  }, [root, words, pair])
  const { value, busy, error } = useLatest(ask)
  const sentences = useMemo(() => value && labSentences(value.view.now.prompt, value.view.compare.prompt), [value])
  return <>
    <aside className="lab-options" aria-label="옵션">
      <label className="lab-words"><span className="field-label">요청 글</span>
        <input className="input" value={words} onChange={(event) => setWords(event.currentTarget.value)} /></label>
      <LabHead onSame={() => setPair({ ...pair, compare: pair.now })} />
      <OptionRows options={options} pair={pair} onChange={setPair} />
    </aside>
    <main className="lab-main" aria-busy={busy}>
      <Status busy={busy} error={error}>그림은 AI가 그려 미리 알 수 없습니다. AI에 보낼 요청을 보여 줍니다. 이 화면에서는 AI를 부르지 않습니다.</Status>
      {value && sentences && <>
        <div className="lab-results">
          {SIDES.map(([side, name]) => <RequestResult key={side} name={name} request={value.view[side]} sentences={sentences[side]} />)}
        </div>
        <Why same={!value.view.effects.length} rows={whyRows(options, value.pair, value.view.effects, requestEffectWords)} />
      </>}
    </main>
  </>
}

function LabHead({ onSame }: { onSame: () => void }) {
  return <div className="lab-row lab-head">
    <button type="button" className="btn btn-sm" title="견줄 설정을 지금 설정과 같게 합니다" onClick={onSame}>두 설정 같게</button>
    {SIDES.map(([side, name]) => <strong key={side}>{name}</strong>)}
  </div>
}

function PixelLab({ root, library, designs }: { root: string; library: LabLibrary; designs: LibraryDesign[] }) {
  const [pair, setPair] = useState<LabPair<LabPixelSettings>>({ now: PIXELS, compare: { ...PIXELS, draftMethod: 'dominant' } })
  const [pictureKey, setPictureKey] = useState<string>(LAB_EXAMPLES[0].id)
  const [marked, setMarked] = useState(true)
  const picks = useMemo(() => designs.flatMap(({ assetId, name, candidates }) => candidates.map(({ candidateId, number, blob }) => {
    const pick: LibraryDesignPick = { assetId, candidateId, blob }
    return { key: `${assetId}:${candidateId}`, label: `${name} · 시안 ${number}`, pick }
  })), [designs])
  const groups = useMemo(() => pixelOptions(library.palettes), [library])
  const problem = pixelSizeProblem(pair.now.size) ?? pixelSizeProblem(pair.compare.size)
  const ask = useMemo(() => {
    if (problem) return null
    const design = picks.find(({ key }) => key === pictureKey)
    const picture: LabPicture = design ? { kind: 'design', pick: design.pick } : { kind: 'example', id: pictureKey }
    return async (): Promise<LabReply<{ view: LabPixelView; pair: typeof pair }>> => {
      const reply = await window.aixelOptionLab.pixels(root, picture, pair)
      return reply.ok ? { ok: true, value: { view: reply.value, pair } } : reply
    }
  }, [root, picks, pictureKey, pair, problem])
  const { value, busy, error } = useLatest(ask)
  const sentences = useMemo(() => value && labSentences(value.view.now.prompt, value.view.compare.prompt), [value])
  const sizeWords = ({ size: { width, height, characterHeight } }: LabPixelSettings): string => `${width}×${height}px, 키 ${characterHeight}px`
  const rows = value && [
    ...value.view.effects.filter(({ key }) => key === 'size').map((effect) => ({
      label: '크기', from: sizeWords(value.pair.now), to: sizeWords(value.pair.compare), ...pixelEffectWords(effect)
    })),
    ...groups.flatMap(({ group, options }) => whyRows(options, value.pair, value.view.effects, pixelEffectWords)
      .map((row) => ({ ...row, label: `${group} · ${row.label}` })))
  ]
  const textChanged = !!value?.view.effects.some((effect) => effect.sentences)
  return <>
    <aside className="lab-options" aria-label="옵션">
      <div className="lab-source">
        {value && <img src={value.view.source} alt="원본 시안" />}
        <label><span className="field-label">예시 그림</span>
          <select className="input" value={pictureKey} onChange={(event) => setPictureKey(event.currentTarget.value)}>
            <optgroup label="앱의 예시">{LAB_EXAMPLES.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}</optgroup>
            {picks.length > 0 && <optgroup label="라이브러리 시안">{picks.map(({ key, label }) => <option key={key} value={key}>{label}</option>)}</optgroup>}
          </select></label>
      </div>
      <LabHead onSame={() => setPair({ ...pair, compare: pair.now })} />
      {groups.map(({ group, options }, i) => <section key={group} aria-label={group}>
        <h3>{group}</h3>
        {i === 0 && <SizeRow pair={pair} onChange={setPair} />}
        <OptionRows options={options} pair={pair} onChange={setPair} />
      </section>)}
    </aside>
    <main className="lab-main" aria-busy={busy && !problem}>
      <div className="lab-bar">
        <Status busy={busy} error={problem ?? error}>AI가 손질하기 전의 앱 초안입니다. 실제 픽셀화에서는 AI가 이 초안의 얼굴과 손을 손질합니다.</Status>
        {value?.view.changed && <label className="check-line"><input type="checkbox" checked={marked} onChange={(event) => setMarked(event.currentTarget.checked)} />
          바뀐 칸 표시 · {value.view.changed.cells}칸</label>}
      </div>
      {value && sentences && rows && <>
        <div className="lab-results">
          {SIDES.map(([side, name]) => <PixelResult key={side} name={name} pixels={value.view[side]}
            marks={side === 'compare' && marked ? value.view.changed?.url ?? null : null} />)}
        </div>
        <Why same={!value.view.effects.length} rows={rows} />
        <details className="lab-touch" key={String(textChanged)} open={textChanged}>
          <summary>손질 AI에 보내는 글 · {runWords(value.view.now)}</summary>
          <p className="hint">AI가 찾은 얼굴과 손의 위치, 남길 특징은 실제 픽셀화에서 이 글에 더해집니다.</p>
          <div className="lab-results">
            {SIDES.map(([side, name]) => <RequestText key={side} sentences={sentences[side]} label={`${name}의 손질 요청 글`} />)}
          </div>
        </details>
      </>}
    </main>
  </>
}

const TABS = [['request', '새 에셋 · 캐릭터 시안 요청'], ['pixels', '픽셀화']] as const

/** W108 옵션 확인: what each option does, with the app's own requests and calculations. Nothing here is saved. */
export function OptionLabScreen({ root, onBack }: { root: string; onBack: () => void }): React.JSX.Element {
  const { settings } = useStageSettings()
  const [tab, setTab] = useState<typeof TABS[number][0]>('request')
  const [read, setRead] = useState<{ library: Omit<LabLibrary, 'tools'>; designs: LibraryDesign[]; gameId: string | null; styleRef: LabRequestSettings['styleRef'] } | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    const load = async (): Promise<void> => {
      const [profiles, styles, palettes, designs] = await Promise.all([
        window.aixelStageSetup.listProfiles(root), window.aixelStyles.list(root), window.aixelPalettes.list(root), window.aixelStageSetup.listLibraryDesigns(root)
      ])
      for (const reply of [profiles, styles, palettes, designs]) if (!reply.ok) throw new Error(reply.error)
      if (!profiles.ok || !styles.ok || !palettes.ok || !designs.ok) return
      const last = localStorage.getItem(LAST_PROFILE_KEY)
      const known = profiles.profiles.some(({ gameId }) => gameId === last)
      const gameId = last === '' ? null : known ? last : profiles.profiles[0]?.gameId ?? null
      const game = gameId === null ? null : await window.aixelStyles.gameStyle(root, gameId)
      const ref = game?.ok ? game.value : null
      const style = styles.value.styles.find(({ styleId }) => styleId === ref?.styleId)
      if (!live) return
      setRead({
        library: { profiles: profiles.profiles, styles: styles.value.styles, palettes: palettes.value },
        designs: designs.designs.filter(({ kind }) => kind === 'character'), gameId,
        styleRef: style ? { styleId: style.styleId, version: style.version } : null
      })
    }
    load().catch((reason: unknown) => { if (live) setError(reason instanceof Error ? reason.message : String(reason)) })
    return () => { live = false }
  }, [root])
  const library = useMemo((): LabLibrary | null => read && settings && {
    ...read.library, tools: RUN_TOOLS.filter((tool) => tool !== 'agy' || settings.agyDraw)
  }, [read, settings])
  const tool = library?.tools.find((name) => name === settings?.defaultTool) ?? 'codex'
  return <div className="app option-lab">
    <TopBar crumbs={[{ label: '라이브러리', onClick: onBack }, { label: '옵션 확인' }]} root={root} />
    <div className="lib-tabs" role="tablist" aria-label="옵션 확인">
      {TABS.map(([id, label]) => <button key={id} type="button" role="tab" className="lib-tab" aria-selected={tab === id} onClick={() => setTab(id)}>{label}</button>)}
      <span className="hint">여기서 바꾼 값은 저장하지 않습니다.</span>
    </div>
    {!library || !read ? <p className="hint lab-loading" role="status">{error ?? '라이브러리 읽는 중'}</p> : TABS.map(([id]) =>
      <div key={id} className="lab-body" role="tabpanel" hidden={tab !== id}>
        {id === 'request' ? <RequestLab root={root} library={library} first={{
          gameId: read.gameId, camera: 'profile', pose: 't', range: 'full', face: 'visible', view: 'front', mannequinReference: false,
          styleRef: read.styleRef, palette: 'profile', goal: 'move', count: 3, tool
        }} /> : <PixelLab root={root} library={library} designs={read.designs} />}
      </div>)}
  </div>
}
