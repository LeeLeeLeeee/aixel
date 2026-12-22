import { useEffect, useMemo, useRef, useState } from 'react'
import { MOTION_TEMPLATES, type MotionTemplate } from '../../shared/motionTemplates'
import { labSentences, type LabPair } from '../../shared/optionLab'
import type { RunTool } from '../../shared/runs'
import { Texts } from './KindLab'
import { firstMotion, labMotions, motionEffectWords, motionOptions, type LabMotion, type LabMotionSettings } from './labMotion'
import { LabHead, OptionRows, SIDES, Status, useLatest, Why, whyRows } from './labParts'

interface Size { width: number; height: number }

function Cut({ rgba, marks, width, height, label }: Size & { rgba: Uint8Array; marks: Uint8Array | null; label: string }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const context = canvas.current?.getContext('2d')
    if (!context) return
    const image = new ImageData(width, height)
    image.data.set(rgba)
    // A changed cell is tinted, as the other tabs lay their marks over the picture.
    marks?.forEach((value, i) => { if (marks[i - i % 4 + 3]) image.data[i] = i % 4 === 3 ? 255 : Math.round(value * 0.65 + rgba[i] * 0.35) })
    context.putImageData(image, 0, 0)
  }, [rgba, marks, width, height])
  return <canvas ref={canvas} width={width} height={height} role="img" aria-label={label} />
}

function MotionResult({ motion: { doc, cuts, words }, name, changed, playing, ...size }: Size & { motion: LabMotion; name: string; changed: (Uint8Array | null)[]; playing: boolean }) {
  const [picked, setPicked] = useState(0)
  const index = Math.min(picked, cuts.length - 1)
  useEffect(() => {
    if (!playing) return
    const timer = setTimeout(() => setPicked((index + 1) % cuts.length), doc.cuts[index].ms)
    return () => clearTimeout(timer)
  }, [playing, index, cuts, doc])
  return <section className="lab-result" aria-label={`${name} 결과`}>
    <h2>{name}</h2>
    <p className="hint">{words}</p>
    <div className="lab-board"><div style={{ aspectRatio: `${size.width} / ${size.height}` }}>
      <Cut {...size} rgba={cuts[index]} marks={null} label={`${name}의 동작`} />
    </div></div>
    <ol className="lab-cuts" aria-label={`${name}의 컷`}>
      {doc.cuts.map(({ id, label, ms }, i) => <li key={id} aria-current={i === index}>
        <Cut {...size} rgba={cuts[i]} marks={changed[i] ?? null} label={`${name}의 ${i + 1}번째 컷`} />
        <span title={label}>{i + 1} · {ms}ms{doc.keys[id] ? '' : ' · 사이'}</span>
      </li>)}
    </ol>
  </section>
}

export function MotionLab({ tool }: { tool: RunTool }) {
  const [template, setTemplate] = useState(MOTION_TEMPLATES[0])
  return <MotionLabBody key={template.id} template={template} tool={tool} onTemplate={setTemplate} />
}

function MotionLabBody({ template, tool, onTemplate }: { template: MotionTemplate; tool: RunTool; onTemplate: (template: MotionTemplate) => void }) {
  const options = useMemo(() => motionOptions(template), [template])
  const [pair, setPair] = useState<LabPair<LabMotionSettings>>(() => {
    const [first] = options
    return { now: firstMotion(template), compare: { ...firstMotion(template), [first.key]: first.values.at(-1)!.value } }
  })
  const [marked, setMarked] = useState(true)
  const [playing, setPlaying] = useState(true)
  const view = useMemo(() => labMotions(template, pair), [template, pair])
  // 자세 잡기 sends the motion's name when nothing is typed.
  const [now, compare] = [pair.now, pair.compare].map(({ request }) => String(request) || template.name)
  const ask = useMemo(() => () => window.aixelOptionLab.pose(tool, { now, compare }), [tool, now, compare])
  const { value, busy, error } = useLatest(ask)
  const sentences = useMemo(() => value && labSentences(value.now.prompt, value.compare.prompt), [value])
  return <>
    <aside className="lab-options" aria-label="옵션">
      <label className="lab-words"><span className="field-label">기본 동작</span>
        <select className="input" value={template.id} onChange={({ currentTarget: { value } }) => onTemplate(MOTION_TEMPLATES.find(({ id }) => id === value)!)}>
          {MOTION_TEMPLATES.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
        </select></label>
      <LabHead onSame={() => setPair({ ...pair, compare: pair.now })} />
      <OptionRows options={options} pair={pair} onChange={setPair} />
      {(pair.now.ease !== null || pair.compare.ease !== null) && <p className="hint">기본 동작은 모든 컷이 키입니다. 채우기를 고르면 1, 4, 7번째 컷만 키로 두고 나머지를 사이 컷으로 바꿔 계산합니다.</p>}
    </aside>
    <main className="lab-main" aria-busy={busy}>
      <div className="lab-bar">
        <Status busy={busy} error={error}>앱의 기본 몸을 옆에서 본 모형입니다. 캐릭터의 그림은 그리지 않으며, 이 화면에서는 AI를 부르지 않습니다.</Status>
        <label className="check-line"><input type="checkbox" checked={playing} onChange={(event) => setPlaying(event.currentTarget.checked)} /> 재생</label>
        {!!view.cells && <label className="check-line"><input type="checkbox" checked={marked} onChange={(event) => setMarked(event.currentTarget.checked)} />
          바뀐 칸 표시 · {view.cells}칸</label>}
      </div>
      <div className="lab-results lab-kinds">
        {SIDES.map(([side, name]) => <MotionResult key={side} name={name} motion={view[side]} width={view.width} height={view.height} playing={playing}
          changed={side === 'compare' && marked ? view.changed : []} />)}
      </div>
      <Why rows={whyRows(options, pair, view.effects, motionEffectWords)} />
      {value && sentences && <Texts title="자세 잡기에서 AI에 보내는 글" name="자세 요청 글" hint="AI는 이 글을 받고, 위 동작의 컷과 키를 도구로 읽습니다."
        open={now !== compare} sentences={sentences} requests={value} />}
    </main>
  </>
}
