import { useEffect, useMemo, useRef, useState } from 'react'
import type { RunView } from '../../../shared/runs'
import type { StageResult, StageView } from '../../../shared/stages'
import {
  basicUiParts, blankUiPart, changedParts, pictureOf, UI_LETTERS, UI_PARTS, UI_PART_LABELS, UI_PART_PICTURES, UI_PICTURE_LABELS, uiColors, uiPartsInPalette, unpackPicture,
  type UiChange, type UiPart, type UiParts, type UiPictureKey, type UiStageView
} from '../../../shared/ui'
import { IconButton } from '../../common/IconButton'
import { RunButton, useRunChoice } from '../../common/RunChoice'
import { EffectSwatches } from '../effects/EffectSwatches'
import { useDraft } from '../effects/draft'
import { pictureShortcutBlocked, WorkspaceFrame } from '../WorkspaceFrame'
import { UiPartEditor, type UiLines, type UiTool } from './UiPartEditor'
import { UiPicture } from './UiPicture'
import { UI_USE, UiScene } from './UiScene'
import { UiSend } from './UiSend'
import { useUiRun } from './useUiRun'

const TOOLS = [['lines', 'size', '모서리 선 끌기'], ['pencil', 'pencil', '연필'], ['eraser', 'eraser', '지우개'], ['picker', 'picker', '색 집기']] as const
const REQUEST_MAX = 300

/** W209: the UI set of one asset, tried as the game shows it, and each part drawn on its 1× picture. */
export function UiWorkspace({ root, assetId, assetName, stage, ui, runs, opening, onLibrary, applyStage }: {
  root: string; assetId: string; assetName: string; stage: StageView; ui: UiStageView; runs: RunView[]
  /** What was said when the asset opened (made, or not openable). */
  opening: string | null
  onLibrary: () => void; applyStage: (result: StageResult, stageId: string) => void
}): React.JSX.Element {
  const { document: { parts }, palette } = ui
  const stageId = stage.def.id
  const target = useMemo(() => ({ root, assetId, stageId }), [root, assetId, stageId])
  const hash = stage.draft?.documentHash ?? null
  const version = stage.versions.at(-1)
  const [pickedPart, setPart] = useState<UiPart | null>(null)
  const part = pickedPart ?? UI_PARTS.find((id) => parts[id]) ?? 'window'
  const [drawing, setDrawing] = useState(false)
  const [tool, setTool] = useState<UiTool>('lines')
  const [lines, setLines] = useState<UiLines>('slice')
  const [pictureKey, setPictureKey] = useState<UiPictureKey>('window')
  const picture = UI_PART_PICTURES[part].includes(pictureKey) ? pictureKey : UI_PART_PICTURES[part][0]
  const [use, setUse] = useState(UI_USE)
  const [ink, setInk] = useState<string | null>(null)
  const [asking, setAsking] = useState(false)
  const [words, setWords] = useState<Partial<Record<UiPart, string>>>({})
  const [showAi, setShowAi] = useState(true)
  const [sending, setSending] = useState(false)
  const [note, setNote] = useState<string | null>(opening)
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const pendingStep = useRef<'undo' | 'redo' | null>(null)
  const choice = useRunChoice('none')
  const ai = useUiRun({ target, runs, hash, applyStage, note: setNote })
  const { detail } = ai
  const locked = !hash ? '작업본이 없습니다.' : busy || ai.busy ? '작업 중입니다.' : null
  // While the AI's picture is shown over the draft there is nothing to draw on.
  const drawWhy = locked ?? (detail ? 'AI 그림을 쓸지 먼저 정해 주세요.' : null)
  const shown = detail && showAi ? changedParts(parts, { [detail.part]: detail.value }) : parts
  const colors = palette ?? uiColors(parts)
  const color = ink && (!palette || palette.includes(ink)) ? ink : colors[0] ?? '#ffffff'

  async function change(work: () => Promise<StageResult>): Promise<boolean> {
    if (pending.current) return false
    pending.current = true
    setBusy(true)
    setNote(null)
    try {
      const result = await work()
      if (!result.ok) pendingStep.current = null
      applyStage(result, stageId)
      setNote(result.ok ? result.message : result.error)
      return result.ok
    } catch (error) {
      pendingStep.current = null
      setNote(error instanceof Error ? error.message : String(error))
      return false
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  function edit(change_: UiChange, reason: string): void {
    if (hash) void change(() => window.aixelStages.editUi(target, { type: 'edit', reason, hash, parts: change_ }))
  }
  const draft = useDraft<UiParts>(busy, (next, reason) =>
    edit(Object.fromEntries(UI_PARTS.filter((id) => next[id] !== parts[id]).map((id) => [id, next[id] ?? null])), reason))
  const step = (type: 'undo' | 'redo'): void => {
    const id = type === 'undo' ? ui.undoId : ui.redoId
    if (hash && id && !drawWhy) void change(() => window.aixelStages.editUi(target, { type, id, hash }))
  }

  useEffect(() => {
    // The pending save's reply supplies the new hash and history ids.
    if (!busy && !pending.current && pendingStep.current) {
      const type = pendingStep.current
      pendingStep.current = null
      step(type)
    }
    const key = (event: KeyboardEvent): void => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.key.toLowerCase() !== 'z' || pictureShortcutBlocked(event)) return
      event.preventDefault()
      const type = event.shiftKey ? 'redo' : 'undo'
      if (busy || pending.current) {
        if (hash && !detail && !ai.busy) pendingStep.current = type
        return
      }
      step(type)
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  const resultId = detail ? ai.run?.runId : undefined
  useEffect(() => {
    if (!resultId || !detail) return
    setShowAi(true)
    setPart(detail.part)
  }, [resultId])

  const open = (id: UiPart): void => { setPart(id); setDrawing(true); setLines('slice') }
  const add = (id: UiPart, blank: boolean): void => {
    edit({ [id]: blank ? blankUiPart(id) : basicUiParts(palette)[id] }, `${UI_PART_LABELS[id]} 더하기`)
    open(id)
    if (blank) setTool('pencil')
  }
  const request = words[part] ?? ui.request
  const ask = async (): Promise<void> => { if (await ai.ask(part, request.trim(), choice.choice)) setAsking(false) }
  const askWhy = locked ?? choice.why ?? (ai.going ? '먼저 요청한 그림을 기다리는 중입니다.' : ai.waiting ? '받은 그림을 쓸지 먼저 정해 주세요.' : !request.trim() ? '그릴 모습을 적어 주세요.' : null)
  const label = UI_PART_LABELS[part]
  const canDraw = drawing && !!shown[part]
  const outside = palette ? uiColors(parts).filter((one) => !palette.includes(one)) : []

  return <WorkspaceFrame showCanvasBackground root={root} crumbs={[{ label: '라이브러리', onClick: onLibrary }, { label: assetName }]}
    task="UI 그림" tasks={[{ tasks: [{ id: stageId, label: stage.def.label, status: '지금', current: true, open: () => undefined }] }]}
    state={ai.going ? 'AI가 그리는 중' : detail ? 'AI 그림 확인' : ai.failed && note === null ? 'AI 요청 실패' : canDraw ? `${label} 그리기` : '써 보기'}
    stateDetail={ai.failed?.failure?.reason}
    next={ai.waiting ? { id: 'take', label: 'AI 그림 쓰기', disabledWhy: locked ?? (detail ? null : 'AI 그림을 읽는 중입니다.'), run: () => void ai.take() }
      : version && stage.draft?.matchesLatest ? { id: 'send', label: '게임에 보내기', run: () => setSending(true) }
      : { id: 'confirm', label: '판으로 확정', disabledWhy: locked ?? stage.confirmWhy, run: () => { if (hash) void change(() => window.aixelStages.confirmStage(target, hash)) } }}
    side={sending ? <UiSend root={root} assetId={assetId} versions={stage.versions} onClose={() => setSending(false)}
      onSent={async () => applyStage(await window.aixelStages.readStage(target), stageId)} /> : undefined}
    bar={<>
      <IconButton icon="wand" label="AI에게 요청" aria-expanded={asking} onClick={() => setAsking(!asking)} />
      {ai.going ? <button type="button" className="ws-btn" disabled={ai.busy || ai.run?.stopping} onClick={() => void ai.cancel()}>요청 멈추기</button> : null}
      {detail ? <div className="ui-row" role="group" aria-label="견주어 보기">
        <button type="button" className="ws-btn" aria-pressed={!showAi} onClick={() => setShowAi(false)}>지금 그림</button>
        <button type="button" className="ws-btn" aria-pressed={showAi} onClick={() => setShowAi(true)}>AI 그림</button>
        <button type="button" className="ws-btn" disabled={ai.busy} onClick={() => void ai.discard()}>버리기</button>
        {detail.changedSince ? <span className="hint hint-warn">요청한 뒤 고친 {UI_PART_LABELS[detail.part]} 그림을 바꿉니다.</span> : null}
      </div> : canDraw && UI_PART_PICTURES[part].length > 1 ? <div className="ui-row" role="group" aria-label={`${label} 그림`}>
        {UI_PART_PICTURES[part].map((key) => <button key={key} type="button" className="ws-btn" aria-pressed={key === picture} onClick={() => setPictureKey(key)}>{UI_PICTURE_LABELS[key]}</button>)}
      </div> : null}
      {canDraw && picture === 'bar-frame' && tool === 'lines' ? <div className="ui-row" role="group" aria-label="끌 선">
        <button type="button" className="ws-btn" aria-pressed={lines === 'slice'} onClick={() => setLines('slice')}>모서리</button>
        <button type="button" className="ws-btn" aria-pressed={lines === 'inset'} onClick={() => setLines('inset')}>채움 자리</button>
      </div> : null}
    </>}
    tools={<>
      <IconButton icon="eye" label="써 보기" tip="right" pressed={!canDraw} onClick={() => setDrawing(false)} />
      {TOOLS.map(([id, icon, name]) => <IconButton key={id} icon={icon} label={name} tip="right" pressed={canDraw && tool === id}
        disabledWhy={shown[part] ? null : `${label} 그림 없음`} onClick={() => { setTool(id); setDrawing(true) }} />)}
    </>}
    canvas={<>
      <div className={canDraw ? 'ui-canvas ui-canvas-draw' : 'ui-canvas'}>
        {canDraw ? <UiPartEditor key={picture} draft={draft} saved={shown} picture={picture} tool={tool} lines={picture === 'bar-frame' ? lines : 'slice'} color={color}
          disabled={!hash || !!detail} onPickColor={(next) => { setInk(next); setTool('pencil') }} /> : null}
        <UiScene draft={draft} saved={shown} use={use} setUse={setUse} only={canDraw ? part : undefined}
          state={!canDraw ? 'normal' : picture === 'button-hover' ? 'hover' : picture === 'button-pressed' ? 'pressed' : 'normal'} picked={part} onPick={setPart} onOpen={open} />
      </div>
      {asking ? <form className="ui-ask" aria-label="AI에게 요청" onSubmit={(event) => { event.preventDefault(); if (!askWhy) void ask() }}>
        <div className="ui-row" role="group" aria-label="그릴 부분">
          {UI_PARTS.map((id) => <button key={id} type="button" className="ws-btn" aria-pressed={id === part} onClick={() => setPart(id)}>{UI_PART_LABELS[id]}</button>)}
        </div>
        <textarea className="input" aria-label="요청 글" rows={3} maxLength={REQUEST_MAX} placeholder="이끼 낀 돌로, 모서리에 작은 잎" value={request}
          onChange={(event) => setWords({ ...words, [part]: event.target.value })} />
        <div className="ui-row">
          <RunButton pick={choice} className="ws-btn" label={`${label} 그리기`} disabled={!!askWhy} title={askWhy ?? undefined} onClick={() => void ask()} />
          <button type="button" className="ws-btn" onClick={() => setAsking(false)}>닫기</button>
        </div>
      </form> : null}
    </>}
    right="wide"
    palette={<div className="ui-details">
      <section aria-label="부분">
        <h3>부분</h3>
        {UI_PARTS.map((id) => <PartRow key={id} part={id} parts={shown} picked={id === part} disabled={!!drawWhy} last={UI_PARTS.filter((one) => parts[one]).length === 1}
          onPick={() => setPart(id)} onOpen={() => open(id)} onAdd={(blank) => add(id, blank)} onRemove={() => edit({ [id]: null }, `${UI_PART_LABELS[id]} 빼기`)} />)}
      </section>
      {canDraw ? <section aria-label="색">
        <h3>색</h3>
        <EffectSwatches colors={colors} color={color} custom={!palette && colors.length < UI_LETTERS.length} onColor={(next) => { setInk(next); setTool('pencil') }} />
      </section> : null}
      {outside.length ? <button type="button" className="ws-btn" disabled={!!drawWhy} onClick={() => palette && edit(changeOf(parts, uiPartsInPalette(parts, palette)), '팔레트 색으로 바꾸기')}>
        팔레트에 없는 {outside.length}색 바꾸기</button> : null}
    </div>}
    checks={(stage.checks?.checks ?? []).map(({ id, level, text }) => ({ id, level: level === 'block' ? 'block' : 'warn', label: text, where: '' }))}
    history={stage.versions.length ? <ul>{stage.versions.map((entry) => <li key={entry.version}>{entry.version}판</li>)}</ul> : undefined}
    undo={{ id: 'undo', label: '되돌리기', key: '⌘Z', disabledWhy: drawWhy ?? (ui.undoId ? null : '되돌릴 것이 없습니다.'), run: () => step('undo') }}
    redo={{ id: 'redo', label: '다시 하기', key: '⇧⌘Z', disabledWhy: drawWhy ?? (ui.redoId ? null : '다시 할 것이 없습니다.'), run: () => step('redo') }}
    note={note ?? (detail ? ai.run?.message : ai.failed?.failure?.reason)} info={infoOf(shown, part, canDraw ? picture : null)} />
}

const changeOf = (before: UiParts, after: UiParts): UiChange => Object.fromEntries(UI_PARTS.filter((id) => before[id] !== after[id]).map((id) => [id, after[id]]))

function infoOf(parts: UiParts, part: UiPart, key: UiPictureKey | null): string {
  const picture = key && pictureOf(parts, key)
  return picture ? `${UI_PART_LABELS[part]} · ${picture.width}×${picture.height}px · ${picture.colors.length}색` : UI_PART_LABELS[part]
}

function PartRow({ part, parts, picked, disabled, last, onPick, onOpen, onAdd, onRemove }: {
  part: UiPart; parts: UiParts; picked: boolean; disabled: boolean; last: boolean
  onPick: () => void; onOpen: () => void; onAdd: (blank: boolean) => void; onRemove: () => void
}): React.JSX.Element {
  const label = UI_PART_LABELS[part]
  const picture = pictureOf(parts, UI_PART_PICTURES[part][0])
  if (!picture) return <div className="ui-part" role="group" aria-label={label}>
    <span className="ui-part-name">{label}</span>
    <button type="button" className="ws-btn" disabled={disabled} onClick={() => onAdd(false)}>기본 그림</button>
    <button type="button" className="ws-btn" disabled={disabled} onClick={() => onAdd(true)}>빈 판</button>
  </div>
  return <div className="ui-part" role="group" aria-label={label}>
    <button type="button" className="ui-part-pick" aria-pressed={picked} title="두 번 누르면 크게 펼쳐 그립니다" onClick={onPick} onDoubleClick={onOpen}>
      <span className="ui-part-picture"><UiPicture cells={unpackPicture(picture)} scale={Math.max(1, Math.floor(48 / Math.max(picture.width, picture.height)))} label={`${label} 작은 그림`} /></span>
      <span>{label}</span>
    </button>
    <IconButton icon="trash" label={`${label} 빼기`} disabledWhy={disabled ? '작업 중입니다.' : last ? '부분 하나는 있어야 합니다.' : null} onClick={onRemove} />
  </div>
}
