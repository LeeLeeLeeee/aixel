import { useEffect, useMemo, useState } from 'react'
import {
  labSentences, type LabPair, type LabPixels, type LabPixelSettings, type LabPixelView,
  type LabReply, type LabRequest, type LabRequestSettings, type LabRequestView, type LabSentence
} from '../../shared/optionLab'
import type { AssetOutputChoice } from '../../shared/assetInputs'
import { characterViewpoint } from '../../shared/mannequin'
import { pixelSizeProblem } from '../../shared/pixelSize'
import { RUN_TOOLS } from '../../shared/runs'
import type { LibraryDesign } from '../../shared/stageSetup'
import type { PixelizationSize } from '../../shared/styles'
import { useStageSettings } from '../common/StageSettings'
import { TopBar } from '../common/TopBar'
import { LAST_PROFILE_KEY } from '../library/NewAssetScreen'
import { ExamplePicture, KindLab, usePicture } from './KindLab'
import { LAB_KINDS, type LabCommon } from './labKinds'
import { pixelEffectWords, pixelOptions, requestEffectWords, requestOptions, type LabLibrary } from './labOptions'
import { MotionLab } from './MotionLab'
import { LabHead, OptionRows, RequestText, runWords, SIDES, Status, useLatest, Why, whyRows, type Side } from './labParts'
import './optionLab.css'

const PIXELS: LabPixelSettings = {
  size: { width: 64, height: 64, characterHeight: 48 }, draftMethod: 'area', palette: null,
  outline: { mode: 'keep' }, dithering: 'off', edgeMidtones: false,
  mix: 'off', mixWidth: 2, finishOutline: false, shade: false, antialias: false
}
const SIZE_FIELDS = [['width', '가로'], ['height', '세로'], ['characterHeight', '키']] as const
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
        <Why rows={whyRows(options, value.pair, value.view.effects, requestEffectWords)} />
      </>}
    </main>
  </>
}

function PixelLab({ root, library, designs }: { root: string; library: LabLibrary; designs: LibraryDesign[] }) {
  const [pair, setPair] = useState<LabPair<LabPixelSettings>>({ now: PIXELS, compare: { ...PIXELS, draftMethod: 'dominant' } })
  const example = usePicture(designs)
  const { picture } = example
  const [marked, setMarked] = useState(true)
  const groups = useMemo(() => pixelOptions(library.palettes), [library])
  const problem = pixelSizeProblem(pair.now.size) ?? pixelSizeProblem(pair.compare.size)
  const ask = useMemo(() => {
    if (problem) return null
    return async (): Promise<LabReply<{ view: LabPixelView; pair: typeof pair }>> => {
      const reply = await window.aixelOptionLab.pixels(root, picture, pair)
      return reply.ok ? { ok: true, value: { view: reply.value, pair } } : reply
    }
  }, [root, picture, pair, problem])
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
      <ExamplePicture {...example} source={value?.view.source ?? null} />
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
        <Why rows={rows} />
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

const TABS = [['request', '캐릭터'], ...LAB_KINDS.map(({ kind, label }) => [kind, label] as const), ['motion', '동작'], ['pixels', '픽셀화']] as const

/** W108 옵션 확인: what each option does, with the app's own requests and calculations. Nothing here is saved. */
export function OptionLabScreen({ root, onBack }: { root: string; onBack: () => void }): React.JSX.Element {
  const { settings } = useStageSettings()
  const [tab, setTab] = useState<typeof TABS[number][0]>('request')
  const [opened, setOpened] = useState<string[]>([TABS[0][0]])
  const [read, setRead] = useState<{ library: Omit<LabLibrary, 'tools'>; designs: LibraryDesign[]; outputs: AssetOutputChoice[]; gameId: string | null; styleRef: LabRequestSettings['styleRef'] } | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    const load = async (): Promise<void> => {
      const [profiles, styles, palettes, designs, outputs] = await Promise.all([
        window.aixelStageSetup.listProfiles(root), window.aixelStyles.list(root), window.aixelPalettes.list(root), window.aixelStageSetup.listLibraryDesigns(root),
        window.aixelStageSetup.listAssetOutputs(root)
      ])
      for (const reply of [profiles, styles, palettes, designs, outputs]) if (!reply.ok) throw new Error(reply.error)
      if (!profiles.ok || !styles.ok || !palettes.ok || !designs.ok || !outputs.ok) return
      const last = localStorage.getItem(LAST_PROFILE_KEY)
      const known = profiles.profiles.some(({ gameId }) => gameId === last)
      const gameId = last === '' ? null : known ? last : profiles.profiles[0]?.gameId ?? null
      const game = gameId === null ? null : await window.aixelStyles.gameStyle(root, gameId)
      const ref = game?.ok ? game.value : null
      const style = styles.value.styles.find(({ styleId }) => styleId === ref?.styleId)
      if (!live) return
      setRead({
        library: { profiles: profiles.profiles, styles: styles.value.styles, palettes: palettes.value },
        designs: designs.designs, outputs: outputs.outputs, gameId,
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
  const common = read && { gameId: read.gameId, styleRef: read.styleRef, palette: 'profile' as const, count: 3, tool } satisfies LabCommon
  const panel = (id: string, library: LabLibrary, first: LabCommon, designs: LibraryDesign[], outputs: AssetOutputChoice[]): React.JSX.Element => {
    const sideView = characterViewpoint(library.profiles.find(({ gameId }) => gameId === first.gameId), {}).singleOnly
    if (id === 'request') return <RequestLab root={root} library={library} first={{
      ...first, camera: 'profile', pose: sideView ? 'stride' : 't', range: 'full', face: 'visible', view: 'front', mannequinReference: false, goal: 'move'
    }} />
    if (id === 'motion') return <MotionLab tool={first.tool} />
    const kind = LAB_KINDS.find((entry) => entry.kind === id)
    if (!kind) return <PixelLab root={root} library={library} designs={designs.filter(({ kind }) => kind === 'character')} />
    return <KindLab root={root} lab={kind.open({ ...library, outputs }, first)} designs={designs.filter((design) => design.kind === id)} />
  }
  return <div className="app option-lab">
    <TopBar crumbs={[{ label: '라이브러리', onClick: onBack }, { label: '옵션 확인' }]} root={root} />
    <div className="lib-tabs" role="tablist" aria-label="옵션 확인">
      {TABS.map(([id, label]) => <button key={id} type="button" role="tab" className="lib-tab" aria-selected={tab === id} onClick={() => {
        setTab(id)
        setOpened((ids) => ids.includes(id) ? ids : [...ids, id])
      }}>{label}</button>)}
      <span className="hint">여기서 바꾼 값은 저장하지 않습니다.</span>
    </div>
    {!library || !read || !common ? <p className="hint lab-loading" role="status">{error ?? '라이브러리 읽는 중'}</p>
      : TABS.filter(([id]) => opened.includes(id)).map(([id]) => <div key={id} className="lab-body" role="tabpanel" hidden={tab !== id}>
        {panel(id, library, common, read.designs, read.outputs)}
      </div>)}
  </div>
}
