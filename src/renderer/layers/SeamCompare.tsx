import { useEffect, useMemo, useRef, useState } from 'react'
import { OpacityControl } from '../common/OpacityControl'
import { baseLoopMs, drawLayerLocal, isEmptyLayer, type Placed, type SampleSources } from '../../shared/layered/sample'
import type { LayeredDoc, PropLayeredStageView, LoopLayer } from '../../shared/layered/types'
import { LayerStage, type LayerFloor } from './LayerStage'
import { useLayerPictures } from './useLayerPictures'

/** Draws two placed pictures of one layer: the left part of `a` and the right part of `b`, split at `split` %. */
function SeamPair({ a, b, split, label }: { a: Placed | null; b: Placed | null; split: number; label: string }): React.JSX.Element {
  const ref = useRef<HTMLCanvasElement>(null)
  const left = Math.min(a?.x ?? 0, b?.x ?? 0), top = Math.min(a?.y ?? 0, b?.y ?? 0)
  const right = Math.max(a ? a.x + a.image.width : 1, b ? b.x + b.image.width : 1)
  const bottom = Math.max(a ? a.y + a.image.height : 1, b ? b.y + b.image.height : 1)
  const w = right - left, h = bottom - top
  const scale = Math.max(1, Math.floor(Math.min(620 / w, 300 / h)))
  useEffect(() => {
    const ctx = ref.current?.getContext('2d')
    if (!ctx) return
    ctx.imageSmoothingEnabled = false
    ctx.fillStyle = '#000000'
    ctx.fillRect(0, 0, w * scale, h * scale)
    const splitX = Math.round((w * scale * split) / 100)
    const draw = (placed: Placed | null, clip: [number, number]) => {
      if (!placed) return
      const canvas = document.createElement('canvas')
      canvas.width = placed.image.width
      canvas.height = placed.image.height
      canvas.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(placed.image.data), placed.image.width, placed.image.height), 0, 0)
      ctx.save()
      ctx.beginPath()
      ctx.rect(clip[0], 0, clip[1] - clip[0], h * scale)
      ctx.clip()
      ctx.drawImage(canvas, (placed.x - left) * scale, (placed.y - top) * scale, placed.image.width * scale, placed.image.height * scale)
      ctx.restore()
    }
    draw(a, [0, splitX])
    draw(b, [splitX, w * scale])
    ctx.fillStyle = '#f08a5d'
    ctx.fillRect(splitX, 0, 1, h * scale)
  })
  return <div className="seam-box"><canvas ref={ref} width={w * scale} height={h * scale} role="img" aria-label={label} /></div>
}

/** The automatic check a layer kind allows (2절): computed for value and scroll layers, by eye for frames. */
function seamCheck(layer: LoopLayer, sources: SampleSources): { chip: string; tone: string; text: string } {
  const { body } = layer
  if (body.kind === 'still') return { chip: '반복 없음', tone: 'chip-wait', text: '정지 레이어는 늘 같은 그림입니다.' }
  if (isEmptyLayer(layer)) return { chip: '비어 있음', tone: 'chip-wait', text: '그림을 채우면 이음새를 봅니다.' }
  if (body.kind === 'frames') return { chip: '해당 없음', tone: 'chip-wait', text: '프레임은 계산으로 알 수 없어 사람이 봅니다.' }
  const B = baseLoopMs(body)
  const end = drawLayerLocal(layer, B, sources)
  const start = drawLayerLocal(layer, 0, sources)
  let diff = 0
  if (!!end !== !!start) diff = Infinity
  else if (end && start) {
    if (end.x !== start.x || end.y !== start.y || end.image.width !== start.image.width || end.image.height !== start.image.height) diff = Infinity
    else for (let i = 3; i < end.image.data.length; i += 4) if ([0, 1, 2, 3].some((k) => end.image.data[i - 3 + k] !== start.image.data[i - 3 + k])) diff++
  }
  const counted = Number.isFinite(diff) ? `다른 칸 ${diff}` : '그림 크기가 다름'
  return {
    chip: diff === 0 ? '통과' : '다름', tone: diff === 0 ? 'chip-mine' : 'chip-changed',
    text: `${Math.round(B)}ms와 0ms 그림을 계산해 견줌 · ${counted}`
  }
}

/**
 * 이음새·판 비교: left, the picked layer's last and first cut (played end → start, or slid apart) with what was checked;
 * right, a saved version against the working copy, slid or overlaid with an opacity bar, both at the same time.
 */
export function SeamCompare({ doc, sources, view, layerId, t, floor, busy, onPickLayer, onRestore }: {
  doc: LayeredDoc
  sources: SampleSources
  view: PropLayeredStageView
  layerId: string
  t: number
  floor: LayerFloor
  busy: boolean
  onPickLayer: (id: string) => void
  onRestore: (version: number, doc: LayeredDoc) => void
}): React.JSX.Element {
  const layer = doc.layers.find((item) => item.id === layerId) ?? doc.layers[0]
  const [seamMode, setSeamMode] = useState<'loop' | 'slide'>('loop')
  const [split, setSplit] = useState(50)
  const [loopAt, setLoopAt] = useState(0)
  const [versionNo, setVersionNo] = useState<number | null>(view.versions[0]?.version ?? null)
  const [compareMode, setCompareMode] = useState<'slide' | 'overlay'>('slide')
  const [compareValue, setCompareValue] = useState(50)
  const version = view.versions.find((item) => item.version === versionNo) ?? null
  const versionSources = useLayerPictures(version?.images ?? {}, version?.base ?? '', view.palette)

  const { body } = layer
  // 끝 → 처음 이어 재생: frames go through the last two and first two cuts at their own times.
  const seamTaus = useMemo(() => {
    if (body.kind === 'frames' && body.cuts.length) {
      const starts: number[] = []
      let at = 0
      for (const cut of body.cuts) { starts.push(at); at += cut.durationMs }
      const n = body.cuts.length
      const order = n >= 4 ? [n - 2, n - 1, 0, 1] : [...Array(n).keys(), ...Array(n).keys()]
      return order.map((i) => ({ tau: starts[i], ms: body.cuts[i].durationMs / layer.speed, label: `${i + 1}` }))
    }
    const B = baseLoopMs(body)
    if (B <= 0) return [{ tau: 0, ms: 1000, label: '1' }]
    const step = Math.max(20, Math.min(100, B / 8))
    return [-3, -2, -1, 0, 1, 2].map((k) => ({ tau: ((B + k * step) % B + B) % B, ms: step / layer.speed, label: k < 0 ? `끝 ${-k}` : `처음 ${k + 1}` }))
  }, [body, layer.speed])
  useEffect(() => setLoopAt(0), [seamTaus])
  useEffect(() => {
    if (seamMode !== 'loop') return
    const timer = window.setTimeout(() => setLoopAt((i) => (i + 1) % seamTaus.length), seamTaus[loopAt]?.ms ?? 100)
    return () => window.clearTimeout(timer)
  }, [seamMode, loopAt, seamTaus])

  const lastTau = body.kind === 'frames' && body.cuts.length ? body.cuts.slice(0, -1).reduce((sum, cut) => sum + cut.durationMs, 0) : Math.max(0, baseLoopMs(body) - 1)
  const check = seamCheck(layer, sources)
  const current = drawLayerLocal(layer, seamTaus[loopAt]?.tau ?? 0, sources)
  return (
    <div className="seam-compare">
      <section className="card seam-card" aria-label="끝 → 처음 이음새">
        <div className="layer-head"><h3>끝 → 처음 이음새</h3><span className="hint">고른 레이어 한 바퀴의 끝과 처음</span></div>
        <div className="side-row">{doc.layers.map((item) => (
          <button key={item.id} type="button" className={item.id === layer.id ? 'btn btn-sm btn-on' : 'btn btn-sm'} aria-pressed={item.id === layer.id}
            onClick={() => onPickLayer(item.id)}>{item.name}</button>
        ))}</div>
        <div className="side-row">
          <span>보는 법</span>
          <button type="button" className={seamMode === 'loop' ? 'btn btn-sm btn-on' : 'btn btn-sm'} aria-pressed={seamMode === 'loop'} onClick={() => setSeamMode('loop')}>끝 → 처음 이어 재생</button>
          <button type="button" className={seamMode === 'slide' ? 'btn btn-sm btn-on' : 'btn btn-sm'} aria-pressed={seamMode === 'slide'} onClick={() => setSeamMode('slide')}>끝과 처음 밀어 보기</button>
        </div>
        {seamMode === 'loop'
          ? <SeamPair a={current} b={current} split={100} label={`${layer.name} 끝 → 처음 반복 재생`} />
          : <SeamPair a={drawLayerLocal(layer, lastTau, sources)} b={drawLayerLocal(layer, 0, sources)} split={split} label={`${layer.name} 왼쪽 끝 컷, 오른쪽 첫 컷`} />}
        <div className="seam-under">
          {seamMode === 'loop'
            ? <p className="seam-order" data-testid="seam-order">{seamTaus.map((item, i) => <span key={i} className={i === loopAt ? 'chip chip-mine' : 'chip chip-wait'}>{item.label}</span>)}</p>
            : <label className="side-row">가운데 선 <input type="range" min={0} max={100} value={split} aria-label="가운데 선" onChange={(event) => setSplit(event.currentTarget.valueAsNumber)} /></label>}
        </div>
        <div className="seam-checks">
          <div><span className="hint">자동 검사 (계산)</span><p data-testid="seam-check"><span className={`chip ${check.tone}`}>{check.chip}</span> {check.text}</p></div>
          <div><span className="hint">눈으로 확인</span><p>{body.kind === 'frames' ? '끝 컷에서 사라진 것이 첫 컷에서 다시 생기면 이어진 것입니다.' : '계산으로 이어짐을 확인했습니다.'}</p></div>
        </div>
      </section>
      <section className="card seam-card" aria-label="판 비교">
        <div className="layer-head"><h3>판 비교</h3><span className="hint">판은 이 단계를 확정할 때 쌓입니다</span></div>
        <div className="side-row">
          <label>견줄 판 <select className="input input-sm" value={versionNo ?? ''} aria-label="견줄 판" disabled={!view.versions.length}
            onChange={(event) => setVersionNo(event.target.value ? Number(event.target.value) : null)}>
            {view.versions.length ? view.versions.map((item) => <option key={item.version} value={item.version}>판 {item.version}</option>) : <option value="">저장한 판 없음</option>}
          </select></label>
          <span className="hint">↔ 지금 작업본</span>
          <span className="side-push" />
          <button type="button" className={compareMode === 'slide' ? 'btn btn-sm btn-on' : 'btn btn-sm'} aria-pressed={compareMode === 'slide'} onClick={() => { setCompareMode('slide'); setCompareValue(50) }}>밀어 보기</button>
          <button type="button" className={compareMode === 'overlay' ? 'btn btn-sm btn-on' : 'btn btn-sm'} aria-pressed={compareMode === 'overlay'} onClick={() => { setCompareMode('overlay'); setCompareValue(50) }}>겹쳐 보기</button>
        </div>
        <LayerStage side={{ doc, sources }} view={view} t={t} floor={floor} maxHeight={240} label="판 비교 무대"
          compare={version ? { other: { doc: version.doc, sources: versionSources }, mode: compareMode, value: compareValue } : null} />
        <div className="seam-under">
          {compareMode === 'slide'
            ? <label className="side-row">가운데 선 <input type="range" min={0} max={100} value={compareValue} aria-label="판 비교 가운데 선" onChange={(event) => setCompareValue(event.currentTarget.valueAsNumber)} /></label>
            : <OpacityControl value={compareValue} onChange={setCompareValue} label={`판 ${versionNo ?? ''}`} />}
        </div>
        <p className="hint">{version ? (compareMode === 'slide' ? `왼쪽 지금 작업본, 오른쪽 판 ${version.version}. 두 판이 같은 시각으로 함께 움직입니다.` : `지금 작업본 위에 판 ${version.version}을 겹칩니다.`) : '이 단계를 한 번 확정하면 판이 생겨 견줄 수 있습니다.'}</p>
        <div className="side-row">
          <button className="btn btn-sm" type="button" disabled={busy || !version} onClick={() => version && onRestore(version.version, version.doc)}>판 {version?.version ?? ''}로 되돌리기</button>
          <span className="hint">레이어 작업본을 그 판으로 덮어씁니다. 위쪽 [되돌리기]로 다시 살릴 수 있고, 판은 그대로 남습니다.</span>
        </div>
      </section>
    </div>
  )
}
