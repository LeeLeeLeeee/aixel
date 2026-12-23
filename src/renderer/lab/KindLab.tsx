import { useMemo, useState } from 'react'
import {
  LAB_EXAMPLES, labDifferences, labSentences, type LabKind, type LabKindView, type LabPair, type LabPicture, type LabReply, type LabRequest, type LabSentence
} from '../../shared/optionLab'
import type { LibraryDesign, LibraryDesignPick } from '../../shared/stageSetup'
import { kindEffectWords, type KindLabSpec, type LabCommon, type OpenLab } from './labKinds'
import { LabHead, OptionRows, RequestText, runWords, SIDES, Status, useLatest, Why, whyRows } from './labParts'

interface Example { picture: LabPicture; pictureKey: string; onPick: (key: string) => void; picks: { key: string; label: string; pick: LibraryDesignPick }[] }

/** The picture the app's calculations start from: a 시안 of the library, or an example of the app. */
export function usePicture(designs: LibraryDesign[], first?: string): Example {
  const picks = useMemo(() => designs.flatMap(({ assetId, name, candidates }) => candidates.map(({ candidateId, number, blob }) => {
    const pick: LibraryDesignPick = { assetId, candidateId, blob }
    return { key: `${assetId}:${candidateId}`, label: `${name} · 시안 ${number}`, pick }
  })), [designs])
  const [pictureKey, onPick] = useState<string>(first ?? LAB_EXAMPLES[0].id)
  const picture = useMemo((): LabPicture => {
    const design = picks.find(({ key }) => key === pictureKey)
    return design ? { kind: 'design', pick: design.pick } : { kind: 'example', id: pictureKey }
  }, [picks, pictureKey])
  return { picture, pictureKey, onPick, picks }
}

export function ExamplePicture({ pictureKey, onPick, picks, source }: Example & { source: string | null }) {
  return <div className="lab-source">
    {source && <img src={source} alt="원본 시안" />}
    <label><span className="field-label">예시 그림</span>
      <select className="input" value={pictureKey} onChange={(event) => onPick(event.currentTarget.value)}>
        <optgroup label="앱의 예시">{LAB_EXAMPLES.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}</optgroup>
        {picks.length > 0 && <optgroup label="라이브러리 시안">{picks.map(({ key, label }) => <option key={key} value={key}>{label}</option>)}</optgroup>}
      </select></label>
  </div>
}

type Sentences = LabPair<LabSentence[]>
const textsOf = ({ now, compare }: LabPair<LabKind>, text: (kind: LabKind) => string): Sentences => labSentences(text(now), text(compare))

/** Both sides of a text, open when an option changes it. */
export function Texts({ title, name, hint, open, sentences, requests }: {
  title: string; name: string; hint?: string; open: boolean; sentences: Sentences; requests?: LabPair<LabRequest | null>
}) {
  return <details className="lab-touch" key={String(open)} open={open}>
    <summary>{title}</summary>
    {hint && <p className="hint">{hint}</p>}
    <div className="lab-results">
      {SIDES.map(([side, sideName]) => {
        const request = requests?.[side]
        if (request === null) return <p key={side} className="hint">AI에 요청하지 않습니다.</p>
        return <div key={side} className="lab-result">
          {request && <>
            <p className="hint">{runWords(request)}</p>
            {request.images.length ? <div className="lab-pictures" aria-label={`${sideName}의 참고 그림 · ${name}`}>
              {request.images.map(({ name: title, url }, i) => <figure key={i}><img src={url} alt={title} /><figcaption title={title}>{title}</figcaption></figure>)}
            </div> : <p className="hint">함께 보내는 참고 그림 없음</p>}
            {request.notice && <p className="hint hint-warn">{request.notice}</p>}
          </>}
          <RequestText sentences={sentences[side]} label={`${sideName}의 ${name}`} />
        </div>
      })}
    </div>
  </details>
}

function KindResult({ made, name, note, marks }: { made: LabKind; name: string; note?: string; marks: string | null }) {
  const { canvas: { width, height }, stages, pictures } = made
  return <section className="lab-result" aria-label={`${name} 결과`}>
    <h2>{name}</h2>
    <p className="hint">{[`캔버스 ${width}×${height}px`, stages.join(' → ')].join(' · ')}</p>
    {note && <p className="hint hint-warn">{note}</p>}
    {pictures.length > 0 && <div className="lab-made">
      {pictures.map(({ name: title, url, width, height }, i) => <figure key={title}>
        <div className="lab-board"><div style={{ aspectRatio: `${width} / ${height}` }}>
          <img src={url} alt={`${name}의 ${title}`} />
          {i === 0 && marks && <img src={marks} alt="" className="lab-marks" />}
        </div></div>
        <figcaption>{title} · {width}×{height}px</figcaption>
      </figure>)}
    </div>}
  </section>
}

export function KindLab({ root, lab, designs }: { root: string; lab: OpenLab; designs: LibraryDesign[] }) {
  return lab.with((spec) => <KindLabBody root={root} spec={spec} designs={designs} />)
}

function KindLabBody<T extends LabCommon>({ root, spec: opened, designs }: { root: string; spec: KindLabSpec<T>; designs: LibraryDesign[] }) {
  const [spec] = useState(opened)
  const { options } = spec
  const [pair, setPair] = useState<LabPair<T>>({ now: spec.first, compare: { ...spec.first, ...spec.second } })
  const [words, setWords] = useState(spec.words)
  const [marked, setMarked] = useState(true)
  const [design] = designs
  const example = usePicture(designs, design && `${design.assetId}:${design.candidates[0].candidateId}`)
  const { picture } = example
  const made = useMemo(() => ({ now: spec.make(pair.now, words), compare: spec.make(pair.compare, words) }), [spec, pair, words])
  const problem = SIDES.flatMap(([side, name]) => made[side].why ? [`${name} · ${made[side].why}`] : [])[0] ?? null
  const ask = useMemo(() => {
    if (problem) return null
    const other = (side: T, from: T, key: keyof T) => {
      const { sent, why } = spec.make(spec.change(side, key, from[key]), words)
      return why ? null : sent
    }
    const swaps = labDifferences(pair).map((key) => ({ key: String(key), now: other(pair.now, pair.compare, key), compare: other(pair.compare, pair.now, key) }))
    return async (): Promise<LabReply<{ view: LabKindView; pair: LabPair<T>; made: typeof made }>> => {
      const reply = await window.aixelOptionLab.kind(root, picture, { now: made.now.sent, compare: made.compare.sent }, swaps)
      return reply.ok ? { ok: true, value: { view: reply.value, pair, made } } : reply
    }
  }, [root, spec, words, picture, pair, made, problem])
  const { value, busy, error } = useLatest(ask)
  const texts = useMemo(() => value && {
    request: textsOf(value.view, ({ request }) => request?.prompt ?? ''), later: textsOf(value.view, ({ later }) => later?.prompt ?? ''),
    values: textsOf(value.view, ({ values }) => values ?? '')
  }, [value])
  const { now, compare } = value?.view ?? {}
  const laterStage = now?.later?.stage ?? compare?.later?.stage
  const effects = value?.view.effects ?? []
  const asks = !!(now?.request || compare?.request)
  return <>
    <aside className="lab-options" aria-label="옵션">
      {spec.example && <ExamplePicture {...example} source={value?.view.source ?? null} />}
      <label className="lab-words"><span className="field-label">요청 글</span>
        <input className="input" value={words} onChange={(event) => setWords(event.currentTarget.value)} /></label>
      <LabHead onSame={() => setPair({ ...pair, compare: pair.now })} />
      <OptionRows options={options} pair={pair} onChange={setPair} change={spec.change} />
    </aside>
    <main className="lab-main" aria-busy={busy && !problem}>
      <div className="lab-bar">
        <Status busy={busy} error={problem ?? error}>{asks || !value
          ? `시안은 AI가 그려 미리 알 수 없습니다. AI에 보낼 요청${spec.example ? '과, 예시 그림으로 앱이 계산한 결과를' : '을'} 보여 줍니다. 이 화면에서는 AI를 부르지 않습니다.`
          : 'AI에 시안을 요청하지 않고, 확정한 재질로 앱이 시작합니다.'}</Status>
        {!!value?.view.changed?.cells && <label className="check-line"><input type="checkbox" checked={marked} onChange={(event) => setMarked(event.currentTarget.checked)} />
          바뀐 칸 표시 · {value.view.changed.cells}칸</label>}
      </div>
      {value && texts && <>
        <div className="lab-results lab-kinds">
          {SIDES.map(([side, name]) => <KindResult key={side} name={name} made={value.view[side]} note={value.made[side].note}
            marks={side === 'compare' && marked ? value.view.changed?.url ?? null : null} />)}
        </div>
        <Why rows={whyRows(options, value.pair, value.view.effects.map((effect) => ({ ...effect, key: effect.key as keyof T })),
          (effect) => kindEffectWords({ ...effect, key: String(effect.key) }, spec.used[effect.key]))} />
        {asks && <Texts title="시안 AI에 보내는 글" name="요청 글" open={effects.some(({ sentences, images, start }) => sentences || images || start)}
          sentences={texts.request} requests={{ now: value.view.now.request, compare: value.view.compare.request }} />}
        {laterStage && <Texts title={`${laterStage} 단계에서 AI에 보내는 글`} name={`${laterStage} 요청 글`} hint="예시 그림이 캔버스에 맞으면 그 그림으로, 아니면 네모로 만든 요청입니다."
          open={effects.some(({ later }) => later)} sentences={texts.later} requests={{ now: value.view.now.later, compare: value.view.compare.later }} />}
        {(now?.values || compare?.values) && <Texts title="게임에 보내는 값" name="게임에 보내는 값" open={effects.some(({ values }) => values)} sentences={texts.values} />}
      </>}
    </main>
  </>
}
