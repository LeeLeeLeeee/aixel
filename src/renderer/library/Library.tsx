import { colorVariantLabel } from '../../shared/colorVariant'
import { AiAssetRecordPanel } from './AiAssetRecordPanel'
import { useContext, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react'
import { MATERIAL_FINISH_STAGE } from '../../shared/tileKinds'
import { ColorVariantDialog } from './ColorVariantDialog'
import { CleanupCard } from './CleanupCard'
import { BodyPlanCard, MannequinCard } from './MannequinCard'
import { PaletteCard } from './PaletteCard'
import { PathCard } from '../effects/PathCard'
import type { PathOpenRequest } from '../effects/pathNav'
import type { NewAssetRequest } from '../../shared/openRequest'
import { useEffectSetNav } from '../effects/effectSetNav'
import { fixLeftPick, libraryPage, madeIds, madeSummary, unsentVersions, type BatchOutcome, type DesignStart, type LibraryPage, type MadeNotice } from './libraryModel'
import { askDesignStep } from '../workspace/characterTabs'
import { OUTCOME_CHIPS } from './BatchRows'
import type { TilesetRemake } from './TileFields'
import { hasBackForm, NewAssetScreen, type AskPick, type PortraitFields, type SketchCharacterFields } from './NewAssetScreen'
import { setSentText, type EffectSetSummary } from '../../shared/effectSets'
import type { BodyPlanList, MannequinDocKind } from '../../shared/mannequinLibrary'
import { sentSuccess, sendCount, type AssetRow, type LibraryResult, type LibraryView } from '../../shared/api'
import { isAssetRun, type RunView } from '../../shared/runs'
import { gameLabel, type StageView } from '../../shared/stages'
import type { DesignSelection } from './InputFields'
import { SentNext } from '../common/SentNext'
import { fitScale } from '../common/images'
import type { MotionAction } from '../../shared/motions'
import { MOTION_ACTION_WORDS, RunNavContext, useDesignJobs } from '../common/RunsMenu'
import { TopBar, useRunQueue } from '../common/TopBar'
import { assetStatus, CHIP_WORDS, elapsedText, filterCounts, stepWords, todoOrder, type AssetStatus, type ChipTone, type FilterKey } from '../stage/words'
import { StateChip } from '../stage/StateChip'
import { useProfileRefresh } from '../useFocus'
import { LibraryEditorMenuContext, LibraryTabs, libraryTitle, type LibTab } from './LibraryEditorFrame'
import { StyleLibrary } from './StyleLibrary'
import { StyleEditor } from './StyleEditor'
import type { LibraryStyle, StyleTarget } from '../../shared/styles'
import { palettePictureStageIds } from '../../shared/palettes'
import { SCENE_METHOD } from '../../shared/scene'
import { characterParts, type ExportPreviewResult, type SendParts } from '../../shared/exportPreview'

export type { PortraitFields, SketchCharacterFields } from './NewAssetScreen'

const THUMB = { width: 112, height: 72 }
const FILTERS: FilterKey[] = ['all', 'mine', 'work', 'wait', 'changed', 'blocked']

const ASSET_SORTS = [['created', '최근 만든 순'], ['name', '이름순'], ['todo', '할 일 순']] as const
type AssetSort = typeof ASSET_SORTS[number][0]
const ASSET_SORT_KEY = 'aixel:library-asset-sort'
const SET_KIND = 'effect-set'
const SET_LABEL = '스킬 그림 묶음'

export interface LibraryList {
  key: string
  search: string
  kind: string
  picked: Map<string, number>
}

export interface TaskOrder {
  root: string
  ids: string[]
}

type ListRow = {
  id: string
  name: string
  createdAt: string | null
  kind: string
  kindLabel: string
  status: AssetStatus | null
} & (
  | { set: EffectSetSummary; row?: never }
  | { set?: never; row: AssetRow; actions: MotionAction[]; design: ReturnType<typeof designSummary>; designUnread: boolean }
)

function rememberedSort(): AssetSort {
  const saved = localStorage.getItem(ASSET_SORT_KEY)
  return saved === 'name' || saved === 'todo' ? saved : 'created'
}

function compareNames(a: ListRow, b: ListRow): number {
  return a.name.localeCompare(b.name, 'ko') || a.id.localeCompare(b.id)
}

function compareCreated(a: ListRow, b: ListRow): number {
  return (b.createdAt ?? '').localeCompare(a.createdAt ?? '') || compareNames(a, b)
}

function setRow(set: EffectSetSummary): ListRow {
  const tone = set.blocked ? 'blocked' : set.changed || set.newer ? 'changed' : null
  return {
    id: `set:${set.setId}`, name: set.name, createdAt: set.createdAt, kind: SET_KIND, kindLabel: SET_LABEL, set,
    status: tone ? {
      chip: { tone, text: CHIP_WORDS[tone] }, stageLabel: '', stageSub: '', openStageId: '',
      text: set.blocked ? `고칠 단계 ${set.blocked}개` : set.changed ? '판으로 저장할 변경' : `새 판 있음 ${set.newer}개`
    } : null
  }
}

export interface OpenTarget {
  assetId: string
  /** The stage to open, or null for an asset without stages (M1 pictures open in the editor). */
  stageId: string | null
  note?: string
  materialRedoReason?: string
}

interface StageRecord {
  revision?: number
  stages: StageView[] | null
  exportStage?: string
}

export function useStageViews(library: LibraryView | null, active: boolean, changing?: Set<string>) {
  const cache = useRef(new Map<string, StageRecord>())
  const [version, update] = useReducer((n: number) => n + 1, 0)
  const [readFor, setReadFor] = useState<LibraryView | null>(null)
  useLayoutEffect(() => {
    if (!library || !active) return
    let live = true
    const records = new Map<string, StageRecord>()
    const pending = library.assets.filter((row) => {
      if (row.problem) return false
      const saved = cache.current.get(row.assetId)
      if (!saved?.stages || row.revision === undefined || saved.revision !== row.revision) return true
      records.set(row.assetId, saved)
      return false
    })
    cache.current = records
    let index = 0
    // Leave room for the editor's own request. Leaving the list cancels unsent reads.
    const next = async (): Promise<void> => {
      while (live && index < pending.length) {
        const { assetId, revision } = pending[index++]
        const result = await window.aixelStages.listStages({ root: library.root, assetId }).catch(() => null)
        if (!live) return
        if (!result?.ok) {
          // Show the failure without waiting for other rows, and retry it on the next visit.
          records.set(assetId, { revision, stages: null })
          update()
          continue
        }
        const graph = result.graph
        const exportStage = graph.method === 'picture-set' || graph.method === SCENE_METHOD ? undefined : graph.exportStage ?? '04-touch'
        records.set(assetId, { revision, stages: result.stages, exportStage })
        update()
      }
    }
    void Promise.all(Array.from({ length: Math.min(4, pending.length) }, next)).then(() => {
      if (live) setReadFor(library)
    })
    return () => { live = false }
  }, [library, active])
  useEffect(() => window.aixelStages.onStageChanged((stage) => {
    const record = cache.current.get(stage.assetId)
    if (!record?.stages) return
    record.stages = record.stages.map((s) => s.def.id === stage.def.id ? stage : s)
    update()
  }), [])
  return useMemo(() => {
    const views = new Map<string, StageView[]>()
    const failed = new Set<string>()
    const exportStages = new Map<string, string>()
    for (const row of library?.assets ?? []) {
      const record = cache.current.get(row.assetId)
      if (row.problem || changing?.has(row.assetId) || !record || record.revision !== row.revision) continue
      if (!record.stages) {
        failed.add(row.assetId)
        continue
      }
      views.set(row.assetId, record.stages)
      if (record.exportStage) exportStages.set(row.assetId, record.exportStage)
    }
    return { views, failed, exportStages, read: !changing && readFor === library }
  }, [library, version, readFor, changing])
}

export type { LibTab } from './LibraryEditorFrame'

export function Library({ stageViews, hidden, result, onResult, onOpen, onMoved, onOpenDesign, onOpenDoc, onMotionBoard, bodies, onOpenBody, onBodiesChanged, onOpenPalette, onOpenCleanupPath, list, setList, taskOrder, setTaskOrder, initialDesign, initialBody, initialPortrait, initialDoorWall, initialTileset, initialPlanned, onMaking, sketchId, sketchVisit, initialTab, showList, onSketch }: {
  stageViews: ReturnType<typeof useStageViews>
  onMotionBoard: () => void
  hidden?: boolean; result: LibraryResult | null; onResult: (r: LibraryResult) => void; onOpen: (t: OpenTarget) => void; /** W144: another tab, the new-asset form or a style was shown. */ onMoved: () => void; onOpenDoc: (kind: MannequinDocKind, id: string) => void
  onOpenDesign?: (t: OpenTarget) => void
  /** M11b 몸 틀: the library's plans (new characters pick one), opening a user plan, and reading them again. */
  bodies: BodyPlanList | null; onOpenBody: (id: string) => void; onBodiesChanged: () => void
  /** M26: opens 「라이브러리 › 팔레트 › 이름」. */
  onOpenPalette: (paletteId: string) => void
  onOpenCleanupPath: (request: PathOpenRequest) => void
  list: LibraryList | null
  setList: (list: LibraryList) => void
  taskOrder: TaskOrder | null
  setTaskOrder: (order: TaskOrder | null) => void
  initialDesign?: DesignSelection
  initialPortrait?: PortraitFields
  initialBody?: SketchCharacterFields
  /** W96: a box wall set's 「이 벽에 맞는 문틀 벌 만들기」: the new-asset screen opens as 문틀 벌 with it picked. */
  initialDoorWall?: string
  initialTileset?: TilesetRemake
  /** W208: a game plan's request the new-asset screen opens filled in with. */
  initialPlanned?: NewAssetRequest
  /** W208: true while assets are being made. */
  onMaking?: (busy: boolean) => void
  sketchId?: string
  sketchVisit?: number
  /** W66 (U2): the tab to open on, e.g. 팔레트 when coming back from a palette. */
  initialTab?: LibTab
  showList?: boolean
  onSketch: (id?: string) => void
}): React.JSX.Element {
  const [opening, setOpening] = useState(false)
  const [variantAsset, setVariantAsset] = useState<string | null>(null)
  // The library opens on its assets; a body sketch in progress opens on 몸 틀, where its panel is.
  const [newSketch, setNewSketch] = useState(false)
  useEffect(() => { if (newSketch) setNewSketch(false) }, [newSketch])
  const [tab, setTab] = useState<LibTab>(sketchId ? 'bodies' : initialTab ?? 'assets')
  const [sketchBackTab, setSketchBackTab] = useState<LibTab | null>(null)
  // W66 (U6b): the list or the new-asset screen, the list's filter, and what 「N개 만들기」 just did. A form left for another
  // screen (a body plan, a render, 「시작 모양 관리」, 「선으로 모양 그리기」) comes back on the new-asset screen.
  const [page, dispatch] = useReducer(libraryPage, null, (): LibraryPage => ({
    making: !!initialPortrait || !!initialDesign || !!initialBody || (!showList && hasBackForm()), filter: 'all', notice: null
  }))
  // The run menu can reopen the same sketch after a tab change, without remounting the library.
  useEffect(() => {
    if (!sketchVisit) return
    setTab('bodies')
    dispatch({ type: 'cancel' })
  }, [sketchVisit])
  const filter = page.filter
  const setFilter = (key: FilterKey): void => dispatch({ type: 'filter', filter: key })
  /** The assets 「N개 만들기」 made while this library was open, marked 「방금 만듦」. */
  const [justMade, setJustMade] = useState<string[]>([])
  /** The new-asset screen's 「시안 다시 보내기」 for a line whose design request did not go. */
  const [resend, setResend] = useState<((assetId: string) => Promise<DesignStart>) | null>(null)
  const [resending, setResending] = useState<string | null>(null)
  const [openPicked, setOpenPicked] = useState(false)
  const [sort, setSort] = useState(rememberedSort)
  /** What the new-asset screen is asked to show, e.g. the table for 「남은 줄 고치기」. */
  const [ask, setAsk] = useState<AskPick | null>(null)
  const askFor = (pick: Omit<AskPick, 'n'>): void => setAsk((old) => ({ ...pick, n: (old?.n ?? 0) + 1 }))
  useEffect(() => {
    if (!initialTileset) return
    askFor({ kind: 'tileset', effectMode: 'frames', tileset: initialTileset })
    dispatch({ type: 'new' })
  }, [initialTileset])
  useEffect(() => {
    if (!initialPlanned) return
    askFor({ kind: initialPlanned.kind, effectMode: 'frames', planned: initialPlanned })
    setStyleEditor(null)
    dispatch({ type: 'new' })
  }, [initialPlanned])
  useEffect(() => {
    if (!initialDoorWall) return
    askFor({ kind: 'door', effectMode: 'frames', doorWall: initialDoorWall })
    dispatch({ type: 'new' })
  }, [initialDoorWall])
  /** W66g 리뷰 1: assets are being made; the way back to the list stays off meanwhile. */
  const [screenBusy, setScreenBusy] = useState(false)
  // W66 리뷰 1: counts up when the 팔레트 tab imports or removes a palette, so the new-asset form reads its list again.
  const [paletteRev, setPaletteRev] = useState(0)
  const [styleRev, setStyleRev] = useState(0)
  const [savedStyle, setSavedStyle] = useState<LibraryStyle | null>(null)
  const [styleEditor, setStyleEditor] = useState<{ target?: StyleTarget; fromForm?: boolean; showUsage?: boolean } | null>(null)
  useEffect(onMoved, [onMoved, tab, page.making, styleEditor])
  const closeStyle = (): void => {
    setStyleRev((rev) => rev + 1)
    setStyleEditor(null)
  }
  const library = result?.ok ? result.library : null
  // W90 토리 ②: 「지금 기준으로 새로 만들기」 on a row whose game profile changed; its error stays on that row.
  const [remake, setRemake] = useState<RemakeState | null>(null)
  const remakeAsset = async (root: string, assetId: string): Promise<void> => {
    if (remake?.busy) return
    setRemake({ assetId, busy: true, error: null })
    const made = await window.aixelStageSetup.remakeWithCurrentProfile(root, assetId)
    if (!made.ok) return setRemake({ assetId, busy: false, error: made.error })
    setRemake(null)
    setJustMade((ids) => [made.assetId, ...ids])
    askDesignStep(root, made.assetId, 'features')
    onOpen({ assetId: made.assetId, stageId: '01-design', note: made.note })
    void window.aixel.currentLibrary().then(onResult)
  }
  const runNav = useContext(RunNavContext)
  const motionActions = runNav?.actions
  const { views, failed, exportStages, read } = stageViews
  const key = JSON.stringify([library?.root, library?.libraryId])
  const current = list?.key === key ? list : { key, search: '', kind: 'all', picked: new Map<string, number>() }
  const { search, kind, picked } = current
  const unsent = library && read ? unsentVersions(library, views, exportStages) : []
  const available = new Map(unsent.map(item => [item.assetId, item.version]))
  const selected = unsent.filter(({ assetId, version }) => picked.get(assetId) === version)
  const toggleSend = (id: string, version: number): void => {
    const next = new Map(picked)
    if (next.get(id) === version) next.delete(id)
    else next.set(id, version)
    setList({ ...current, picked: next })
  }
  const paletteSources = read && tab === 'palettes' ? library?.assets.filter((row) => {
    if (row.problem || row.method !== 'pixel') return false
    const stages = views.get(row.assetId) ?? []
    const stageIds = palettePictureStageIds(stages.map(({ def }) => def), exportStages.get(row.assetId) ?? '04-touch')
    return stages.some(({ def, versions }) => versions.length > 0 && stageIds.includes(def.id))
  }) ?? [] : []
  const jobs = useDesignJobs(library?.root ?? null)
  const queue = useRunQueue(library?.root ?? null)
  const runs = useMemo<RunView[]>(() => (queue ? [...queue.running, ...queue.waiting, ...queue.recent].filter(isAssetRun) : []), [queue])
  const [now, setNow] = useState(Date.now)
  const timing = jobs.some((job) => job.target) || runs.some((run) => run.state === 'running' && run.startedAt)
  useEffect(() => {
    if (!timing) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [timing])

  const rows = useMemo<ListRow[]>(() => {
    if (!library) return []
    const assets: ListRow[] = library.assets
      .map((asset) => {
        const character = asset.kind === 'character'
        const row = character && asset.stageLabel === '디자인' ? { ...asset, stageLabel: stepWords.design[0] } : asset
        const pending = !row.problem && !views.has(row.assetId)
        const stageViews = views.get(row.assetId) ?? []
        const stages = character ? stageViews.map((stage) => stage.def.id === '01-design'
          ? { ...stage, def: { ...stage.def, label: stepWords.design[0] } } : stage) : stageViews
        const stageStatus = assetStatus(stages, runs.filter((run) => run.target.assetId === row.assetId), row.oldMotions, now, row.pendingMotions, row.wholeMotions)
        const actions = pending || row.problem || row.migrationState ? [] : (motionActions ?? []).filter(({ target }) => target.assetId === row.assetId)
        const firstAction = actions[0]
        const job = jobs.find((item) => item.target?.assetId === row.assetId)
        const status: AssetStatus | null = job?.target ? {
          stageLabel: row.stageLabel, stageSub: '', openStageId: job.target.stageId,
          chip: { tone: 'work', text: CHIP_WORDS.work },
          text: job.progress + ' · ' + elapsedText(job.startedAt, now)
        } : pending ? null : firstAction ? {
          ...(stageStatus ?? { stageLabel: row.stageLabel, stageSub: '', text: row.stateText }),
          openStageId: stageStatus?.openStageId ?? firstAction.target.stageId,
          chip: { tone: 'mine', text: CHIP_WORDS.mine }
        } : stageStatus && row.migrationState ? { ...stageStatus, chip: null, text: row.stateText, detail: undefined } : stageStatus
        const designed = row.kind === 'character' && row.method === 'pixel' && !row.migrationState
        const design = designed
          ? designSummary(stages.find(({ def }) => def.id === '01-design'), queue?.designFailures?.[row.assetId])
          : null
        return {
          id: `asset:${row.assetId}`, name: row.name, createdAt: row.createdAt, kind: row.problem ? 'unknown' : row.kind ?? 'unknown',
          kindLabel: row.problem ? '읽지 못함' : row.kindLabel,
          row: pending ? { ...row, stateText: failed.has(row.assetId) ? '단계 읽기 실패' : '확인 중' } : row,
          status, actions, design, designUnread: designed && pending
        }
      })
    return [...assets, ...library.effectSets.map(setRow)]
  }, [library, views, jobs, runs, now, motionActions, queue, failed])
  const root = library?.root ?? null
  const order = taskOrder?.root === root ? taskOrder : null
  const settled = read && queue !== null && motionActions !== null
  const positions = useMemo(() => new Map(order?.ids.map((id, index) => [id, index])), [order])
  const sorted = useMemo(() => {
    if (sort === 'created') return [...rows].sort(compareCreated)
    if (sort === 'name') return [...rows].sort(compareNames)
    if (!order) return [...rows].sort((a, b) => todoOrder(a, b) || compareNames(a, b))
    const at = (row: ListRow): number => positions.get(row.id) ?? -1
    return [...rows].sort((a, b) => at(a) - at(b) || compareCreated(a, b))
  }, [rows, sort, order, positions])
  // Keep the captured order across reads and editor visits. Add newly seen rows ahead of the captured rows.
  useEffect(() => {
    if (sort !== 'todo' || !root || !settled) return
    if (order && rows.length === order.ids.length && rows.every(({ id }) => positions.has(id))) return
    setTaskOrder({ root, ids: sorted.map(({ id }) => id) })
  }, [sort, root, settled, order, rows, positions, sorted, setTaskOrder])
  const kinds = new Map(sorted.map((row) => [row.kind, row.kindLabel]))
  const pickedKind = kinds.has(kind) ? kind : 'all'
  const matching = sorted.filter((row) => (pickedKind === 'all' || row.kind === pickedKind)
    && row.name.toLocaleLowerCase('ko').includes(search.trim().toLocaleLowerCase('ko')))
  const counts = filterCounts(matching)
  const shown = matching.filter((row) => filter === 'all' || row.status?.chip?.tone === filter)

  // W66g 리뷰 5: another library: the last one's notice, its 「시안 다시 보내기」 and its 「방금 만듦」 marks go.
  useEffect(() => {
    dispatch({ type: 'otherLibrary' })
    setSketchBackTab(null)
    setResend(null)
    setResending(null)
    setJustMade([])
    setOpenPicked(false)
    setSavedStyle(null)
    setStyleEditor(null)
  }, [root])

  const madeMany = (notice: MadeNotice, again: (assetId: string) => Promise<DesignStart>): void => {
    const ids = madeIds(notice)
    if (ids.length) {
      setJustMade((old) => [...ids, ...old.filter((id) => !ids.includes(id))])
      setResend(() => again)
      setList({ ...current, search: '', kind: 'all' })
      // 리뷰 4: the new rows and the notice are on the 에셋 tab, whichever tab the screen was opened from.
      setTab('assets')
      void window.aixel.currentLibrary().then(onResult)
    }
    dispatch({ type: 'madeMany', notice })
  }
  const resendDesign = async (outcome: BatchOutcome): Promise<void> => {
    if (!resend || !outcome.assetId) return
    setResending(outcome.assetId)
    try {
      const started = await resend(outcome.assetId).catch((error: unknown): DesignStart => ({
        ok: false, error: error instanceof Error ? error.message : '시안 요청 실패'
      }))
      dispatch({ type: 'resent', assetId: outcome.assetId, outcome: started.ok
        ? { ...outcome, state: 'made', text: '시안 요청 다시 보냄', runId: started.run?.runId }
        : { ...outcome, state: 'noDesign', text: `시안 재요청 실패 · ${started.error}`, runId: undefined } })
    } finally {
      setResending(null)
    }
  }

  const open = async (): Promise<void> => {
    setOpening(true)
    try {
      const next = await window.aixel.openLibrary()
      if (next.ok) setTaskOrder(null)
      if (next.ok && next.library.root !== library?.root) setAsk(null)
      if (next.ok && next.library.root !== library?.root && sketchId) onSketch()
      onResult(next)
    } finally {
      setOpening(false)
    }
  }

  const [portrait, setPortrait] = useState(initialPortrait)
  const making = page.making && !!library
  const notice = page.notice
  const newAsset = (): void => {
    setSketchBackTab(null)
    dispatch({ type: 'new' })
  }
  const startBodySketch = (): void => {
    setSketchBackTab(tab)
    onSketch()
    setNewSketch(true)
    setTab('bodies')
    dispatch({ type: 'cancel' })
  }
  const closeBodySketch = (): void => {
    if (sketchId) onSketch()
    if (sketchBackTab === null) return
    setTab(sketchBackTab)
    newAsset()
  }
  return (<>
    <div className="app w79-library" hidden={!!styleEditor}>
      <TopBar crumbs={making ? [{ label: '라이브러리', onClick: () => dispatch({ type: 'cancel' }), disabledWhy: screenBusy ? '에셋 만드는 중' : null },
        { label: '새 에셋 만들기' }] : [{ label: '라이브러리' }]}
        root={library?.root ?? null} runDisabledWhy={screenBusy ? '에셋 만드는 중' : undefined} />
      <main className="page lib-main" hidden={making}>
        <div className="page-head">
          <div>
            <h1>{libraryTitle(library?.name)}</h1>
            {/* M52-9: the folder's own name; the whole path only on hover. */}
            <p className="sub" title={library?.root}>{library ? `${library.root.split(/[\/\\]/).filter(Boolean).at(-1) ?? library.root} 폴더 · 에셋 ${rows.length}개` : ' '}</p>
          </div>
          {library ? <div className="page-head-actions">
            {tab === 'assets' && selected.length > 0 && <>
              <button type="button" className="btn" onClick={() => setList({ ...current, picked: new Map() })}>선택 해제</button>
              <button type="button" className="btn-primary" onClick={() => { setOpenPicked(true); setTab('export') }}>선택한 {selected.length}개 보내기</button>
            </>}
            <button type="button" className="btn" onClick={() => void open()} disabled={opening || screenBusy}>다른 라이브러리 열기</button>
            {tab !== 'assets' || rows.length > 0 ? <button type="button" className="btn-primary lib-new" onClick={newAsset}>새 에셋 만들기</button> : null}
          </div> : null}
        </div>
        {result === null ? <p className="note">라이브러리 읽는 중…</p> : null}
        {result && !result.ok ? <div className="note lib-empty">
          <p role="status">{result.error ? '라이브러리 열기 실패' : '라이브러리 없음'}</p>
          {result.error ? <details><summary>오류 상세</summary><p className="hint">{result.error}</p></details> : null}
          <button type="button" className="btn-primary lib-new" onClick={() => void open()} disabled={opening}>라이브러리 열기</button>
          <p className="hint">빈 폴더를 고르면 새로 만듭니다.</p>
        </div> : null}
        {library ? <LibraryTabs tab={tab} count={rows.length} panel="lib-tab-panel"
          onTab={(id) => { if (id !== tab) setSketchBackTab(null); setOpenPicked(false); setTab(id) }} /> : null}
        {library ? <div hidden={tab === 'assets'} id={tab === 'assets' ? undefined : 'lib-tab-panel'} role="tabpanel" aria-labelledby={`lib-tab-${tab}`} className={tab === 'ai-record' ? 'lib-tab-panel ai-record-tab' : 'lib-tab-panel'}>
          {tab === 'export' ? <ExportCard key={key} library={library} unsent={unsent} selected={selected} openPicked={openPicked}
            onCancel={() => setTab('assets')}
            read={read} onSets={() => {
              setList({ ...current, search: '', kind: SET_KIND })
              setFilter('all')
              setTab('assets')
            }} onSent={() => window.aixel.currentLibrary().then(onResult)} /> : null}
          {tab === 'ai-record' ? <AiAssetRecordPanel key={library.root} root={library.root} /> : null}
          {tab === 'palettes' ? <PaletteCard key={library.root} root={library.root} assets={paletteSources} onOpen={onOpenPalette} onChanged={() => setPaletteRev((n) => n + 1)} /> : null}
          {tab === 'styles' ? <StyleLibrary key={`${library.root}:${styleRev}`} root={library.root}
            onOpenStyle={(styleId, showUsage) => setStyleEditor({ target: { styleId }, showUsage })}
            onNewStyle={() => setStyleEditor({})} onOpenDraft={(draftId) => setStyleEditor({ target: { draftId } })} /> : null}
          <BodyPlanCard key={`bodies:${library.root}`} active={tab === 'bodies' && !making && !hidden} root={library.root} bodies={bodies} onOpenBody={onOpenBody} onBodiesChanged={onBodiesChanged}
            sketchId={sketchId} newSketch={newSketch} onSketch={onSketch} onCloseSketch={closeBodySketch} />
          {tab === 'motions' ? <MannequinCard key={`motions:${library.root}`} active={!making && !hidden} root={library.root} onOpen={onOpenDoc} onBoard={onMotionBoard} bodies={bodies} /> : null}
          {tab === 'cleanup' ? <>
            <CleanupCard key={JSON.stringify([library.root, library.libraryId])} library={library} />
            <PathCard key={library.root} root={library.root}
              onEdit={(open) => onOpenCleanupPath({ open })} onNew={(use) => onOpenCleanupPath({ use })} />
          </> : null}
        </div> : null}
        {library && tab === 'assets' ? (
          <div id="lib-tab-panel" role="tabpanel" aria-labelledby="lib-tab-assets">
            {/* W65: an empty library has nothing to filter; it shows only how to start. */}
            {rows.length > 0 ? <div className="lib-filters">
              <div className="lib-chips" role="group" aria-label="거르기">
                {FILTERS.map((key) => (
                  <button key={key} type="button" className="filter-chip" aria-pressed={filter === key} onClick={() => setFilter(key)}>
                    {key === 'all' ? '모두' : CHIP_WORDS[key as ChipTone]} {counts[key]}<span className="lib-picked" aria-hidden="true"> · 선택</span>
                  </button>
                ))}
              </div>
              <div className="lib-list-options">
                <select className="input" aria-label="에셋 종류" value={pickedKind} onChange={(e) => setList({ ...current, kind: e.target.value })}>
                  <option value="all">모든 종류</option>
                  {[...kinds].sort(([, a], [, b]) => a.localeCompare(b, 'ko')).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                </select>
                <select className="input" aria-label="목록 순서" value={sort} onChange={(e) => {
                  const picked = ASSET_SORTS.find(([id]) => id === e.target.value)
                  if (!picked) return
                  setTaskOrder(null)
                  setSort(picked[0])
                  localStorage.setItem(ASSET_SORT_KEY, picked[0])
                }}>
                  {ASSET_SORTS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                </select>
                <input className="input lib-search" placeholder="이름으로 찾기" value={search} onChange={(e) => setList({ ...current, search: e.target.value })} />
              </div>
            </div> : null}
            {notice ? <MadeNoticeBar notice={notice} root={library.root} now={now} limit={queue?.limit} onOpenDesign={onOpenDesign ?? onOpen} resending={resending} canResend={resend !== null}
              onResend={(o) => void resendDesign(o)} onFixLeft={() => { askFor(fixLeftPick(notice)); dispatch({ type: 'fixLeft' }) }} onClose={() => dispatch({ type: 'closeNotice' })} /> : null}
            {rows.length === 0 ? <EmptyLibraryNote root={library.root} onNew={newAsset} /> : null}
            {rows.length > 0 && sort === 'todo' && !order && <p className="hint" role="status">할 일 읽는 중</p>}
            {rows.length > 0 && (sort !== 'todo' || order) && shown.length === 0 ? <div className="note lib-empty"><p>맞는 에셋 없음</p><button type="button" className="btn" onClick={() => { setList({ ...current, search: '', kind: 'all' }); setFilter('all') }}>모든 에셋 보기</button></div> : null}
            {shown.length > 0 && (sort !== 'todo' || order) ? <AssetTable rows={shown} available={available} picked={picked} toggleSend={toggleSend} onOpen={onOpen} onColorVariant={setVariantAsset} justMade={justMade} remake={remake} onRemake={(assetId) => void remakeAsset(library.root, assetId)} /> : null}
          </div>
        ) : null}
      </main>
      {library && variantAsset && <ColorVariantDialog target={{ root: library.root, assetId: variantAsset }}
        onClose={() => setVariantAsset(null)} onMade={(assetId) => {
          setVariantAsset(null)
          setJustMade(ids => [...ids, assetId])
          void window.aixel.currentLibrary().then(onResult)
        }} />}
      {library ? (
        <NewAssetScreen key={portrait?.ref.assetId ?? library.root} hidden={!!hidden || !making || !!styleEditor} libraryName={library.name} onCancel={() => { setPortrait(undefined); dispatch({ type: 'cancel' }) }} onBusy={(busy) => { setScreenBusy(busy); onMaking?.(busy) }}
          root={library.root} bodies={bodies} initialDesign={initialDesign} initialBody={initialBody} initialPortrait={portrait} characters={library.assets.filter((a) => a.kind === 'character' && !a.problem)}
          names={library.assets.filter((a) => !a.problem).map((a) => a.name)} ask={ask} paletteRev={paletteRev} styleRev={styleRev} savedStyle={savedStyle}
          onRedoMaterial={(assetId, materialRedoReason) => onOpen({ assetId, stageId: MATERIAL_FINISH_STAGE, materialRedoReason })}
          onNewStyle={() => setStyleEditor({ fromForm: true })} onMade={(t) => {
            onBodiesChanged()
            onOpen(t)
            void window.aixel.currentLibrary().then(onResult)
          }} onMadeMany={(notice, again) => { onBodiesChanged(); madeMany(notice, again) }} onNewBodySketch={startBodySketch} />
      ) : null}
    </div>
    {library && styleEditor ? <LibraryEditorMenuContext.Provider value={{ name: library.name, count: rows.length, tab: 'styles', onTab: (tab) => {
      closeStyle()
      setTab(tab)
      setSketchBackTab(null)
      dispatch({ type: 'cancel' })
    } }}>
      <StyleEditor root={library.root} target={styleEditor.target} showUsage={styleEditor.showUsage}
        onBack={closeStyle} onLibrary={closeStyle}
        onSaved={styleEditor.fromForm ? (style) => { setSavedStyle(style); closeStyle() } : undefined} />
    </LibraryEditorMenuContext.Provider> : null}
  </>)
}

type BatchRuns = {
  root: string
  outcomes: readonly BatchOutcome[]
  state: 'reading' | 'read' | 'failed'
  runs: ReadonlyMap<string, RunView>
}

function useBatchRuns(root: string | undefined, outcomes: readonly BatchOutcome[]) {
  const [result, setResult] = useState<BatchRuns>()
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    const ids = new Set(outcomes.flatMap(({ runId }) => runId ? [runId] : []))
    if (!root || !ids.size) return
    let active = true
    let state: BatchRuns['state'] = 'reading'
    const runs = new Map<string, RunView>()
    const publish = () => setResult({ root, outcomes, state, runs: new Map(runs) })
    publish()
    const off = window.aixelRuns.onRunChanged((run) => {
      if (isAssetRun(run) && run.target.root === root && ids.has(run.companionOf ?? run.runId)) {
        runs.set(run.runId, run)
        publish()
      }
    })
    void window.aixelRuns.batchRuns(root, [...ids]).then((snapshot) => {
      if (!active) return
      for (const run of snapshot) {
        if (!runs.has(run.runId)) runs.set(run.runId, run)
      }
      state = 'read'
      publish()
    }, () => {
      if (!active) return
      state = 'failed'
      publish()
    })
    return () => {
      active = false
      off()
    }
  }, [root, outcomes, retry])

  return { result: result && result.root === root && result.outcomes === outcomes ? result : null,
    readAgain: () => setRetry((n) => n + 1) }
}

const DESIGN_PROGRESS = {
  reading: { className: 'chip chip-wait', words: '만듦 · 시안 상태 읽는 중' },
  unread: { className: 'chip chip-changed', words: '만듦 · 시안 상태 읽기 실패' },
  waiting: { className: 'chip chip-wait', words: '만듦 · 시안 대기' },
  running: { className: 'chip chip-work', words: '만듦 · 시안 만드는 중' },
  done: { className: 'chip chip-wait', words: '만듦 · 시안 나옴' },
  failed: { className: 'chip chip-changed', words: '만듦 · 시안 실패' }
}

function designProgress(attempts: readonly RunView[], state: BatchRuns['state'], now: number): { state: keyof typeof DESIGN_PROGRESS; detail?: string } {
  const done = attempts.filter((run) => run.state === 'done')
  if (done.length) {
    const count = done.reduce((sum, run) => sum + (run.progress.done ?? 0), 0)
    return { state: 'done', detail: count ? `시안 ${count}장 · 고를 차례` : '고를 차례' }
  }
  const running = attempts.find((run) => run.state === 'running')
  if (running) return { state: 'running', detail: `실행 중 · ${elapsedText(running.startedAt ?? running.queuedAt, now)}` }
  const queued = attempts.find((run) => run.state === 'queued')
  if (queued) return { state: 'waiting', detail: queued.ahead === null ? undefined : `대기열 ${queued.ahead + 1}` }
  if (state === 'reading') return { state }
  if (state === 'failed' || !attempts.length) return { state: 'unread' }
  return { state: 'failed', detail: attempts.find((run) => run.failure)?.failure?.reason }
}

export function MadeNoticeBar({ notice, resending, canResend, onResend, onFixLeft, onClose, root, now = Date.now(), limit = 5, onOpenDesign }: {
  root?: string; now?: number; limit?: number; onOpenDesign?: (target: OpenTarget) => void
  notice: MadeNotice; resending: string | null; canResend: boolean
  onResend: (outcome: BatchOutcome) => void; onFixLeft: () => void; onClose: () => void
}): React.JSX.Element {
  const { result, readAgain } = useBatchRuns(root, notice.outcomes)
  const byRequest = new Map<string, RunView[]>()
  for (const run of result?.runs.values() ?? []) {
    const id = run.companionOf ?? run.runId
    const attempts = byRequest.get(id)
    if (attempts) attempts.push(run)
    else byRequest.set(id, [run])
  }
  const lines = notice.outcomes.map((outcome) => ({ outcome, progress: root && outcome.state === 'made' && outcome.runId
    ? designProgress(byRequest.get(outcome.runId) ?? [], result?.state ?? 'reading', now) : null }))
  const counts = { reading: 0, unread: 0, waiting: 0, running: 0, done: 0, failed: 0 }
  for (const { progress } of lines) {
    if (progress) counts[progress.state]++
  }
  const summary = [counts.waiting && `대기 ${counts.waiting}줄`, counts.running && `만드는 중 ${counts.running}줄`,
    counts.done && `시안 나옴 ${counts.done}줄`, counts.failed && `시안 실패 ${counts.failed}줄`].filter(Boolean).join(' · ')
  return (
    <section className="lib-notice" aria-label="한꺼번에 만든 결과">
      <div className="lib-notice-head">
        <p><strong>{madeSummary(notice.outcomes)}</strong>{` ${notice.kindLabel} ${notice.outcomes.length}줄 · 줄마다 시안 ${notice.count ?? 3}장 · 동시 실행 ${limit}개`}
          {summary ? <span className="hint">{` · ${summary}`}</span> : null}</p>
        {counts.unread ? <button type="button" className="btn btn-sm" onClick={readAgain}>시안 상태 다시 읽기</button> : null}
        <button type="button" className="btn btn-sm" onClick={onClose}>닫기</button>
      </div>
      <ul className="lib-notice-lines">
        {lines.map(({ outcome, progress }, i) => {
          const chip = progress ? DESIGN_PROGRESS[progress.state] : OUTCOME_CHIPS[outcome.state]
          const detail = progress ? progress.detail : outcome.text
          const retry = canResend && (outcome.state === 'noDesign' || progress?.state === 'failed') ? onResend : undefined
          const open = progress?.state === 'done' || progress?.state === 'failed' ? onOpenDesign : undefined
          return <li key={outcome.assetId ?? `line-${i}`}>
            <span className={chip.className}>{chip.words}</span>
            <strong>{outcome.name}</strong>
            {outcome.styleLabel ? <span className="hint">{outcome.styleLabel}</span> : null}
            {detail ? <span className="hint">{outcome.state === 'failed' ? `${detail} · 만들기 표에 남김` : detail}</span> : null}
            {retry || open ? <DesignOutcomeActions outcome={outcome} resending={resending} retry={retry} open={open} /> : null}
            {outcome.state === 'failed' ? <button type="button" className="btn" onClick={onFixLeft}>남은 줄 고치기</button> : null}
          </li>
        })}
      </ul>
    </section>
  )
}

function DesignOutcomeActions({ outcome, resending, retry, open }: {
  outcome: BatchOutcome; resending: string | null
  retry?: (outcome: BatchOutcome) => void; open?: (target: OpenTarget) => void
}) {
  const id = outcome.assetId
  return <div className="batch-result-actions">
    {id && open ? <button type="button" className="btn" onClick={() => open({ assetId: id, stageId: '01-design' })}>디자인 고르기 열기</button> : null}
    {retry ? <button type="button" className="btn" disabled={resending !== null} onClick={() => retry(outcome)}>
      {resending === id ? '보내는 중…' : '시안 요청만 다시'}
    </button> : null}
  </div>
}

/** W65: an empty library says how to start, and which games new assets can be made for (game-workbench connects them). */
function EmptyLibraryNote({ root, onNew }: { root: string; onNew: () => void }): React.JSX.Element {
  const [games, setGames] = useState<Awaited<ReturnType<typeof window.aixelStageSetup.listProfiles>> | null>(null)
  const refresh = useProfileRefresh(root)
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    let live = true
    void window.aixelStageSetup.listProfiles(root).then((r) => { if (live) setGames(r) })
    return () => { live = false }
  }, [root, refresh, retry])
  const linked = games?.ok ? games.profiles.map((p) => `${gameLabel(p)} (캐릭터 키 ${p.characterHeight}px)`).join(', ') : ''
  return (
    <div className="note lib-empty">
      <p>에셋 없음</p>
      <button type="button" className="btn-primary lib-new" onClick={onNew}>새 에셋 만들기</button>
      <p className="hint" role="status">{games === null ? '게임 연결 읽는 중…' : !games.ok ? '게임 프로필 읽기 실패'
        : linked ? `연결된 게임 · ${linked}` : '연결된 게임 없음 · game-workbench › 게임 설정'}</p>
      {games?.ok === false ? <div className="lib-empty">
        <button type="button" className="btn" onClick={() => { setGames(null); setRetry((n) => n + 1) }}>다시 시도</button>
        <details><summary>오류 상세</summary><p className="hint">{games.error}</p></details>
      </div> : null}
    </div>
  )
}

interface RemakeState {
  assetId: string
  busy: boolean
  error: string | null
}

const DESIGN_DATE = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium', timeStyle: 'medium' })

function designSummary(stage: StageView | undefined, failedAt: string | undefined) {
  if (!stage?.design) return null
  const { pickedId, draftSavedAt, candidates } = stage.design
  const confirmed = stage.versions.at(-1)
  const newest = candidates.at(-1)
  const pickedAt = pickedId ? draftSavedAt : undefined
  const lastSavedAt = [confirmed?.committedAt, newest?.createdAt, pickedAt]
    .reduce<string | undefined>((latest, at) => at && (!latest || at > latest) ? at : latest, undefined)
  if (failedAt && (!lastSavedAt || failedAt > lastSavedAt)) return { label: '시안 실패', at: failedAt }
  if (confirmed) return { label: '디자인 확정', at: confirmed.committedAt }
  if (pickedAt) return { label: '시안 선택함', at: pickedAt }
  return newest ? { label: '시안 선택 전', at: newest.createdAt } : null
}

function AssetTable({ rows, available, picked, toggleSend, onOpen, justMade, remake, onRemake, onColorVariant }: {
  available: Map<string, number>
  picked: Map<string, number>
  toggleSend: (assetId: string, version: number) => void
  rows: ListRow[]; onOpen: (t: OpenTarget) => void; justMade: readonly string[]
  remake: RemakeState | null; onRemake: (assetId: string) => void; onColorVariant: (assetId: string) => void
}): React.JSX.Element {
  const runNav = useContext(RunNavContext)
  const setNav = useEffectSetNav()
  const [taskAsset, setTaskAsset] = useState<string | null>(null)
  return (
    <table className="assets">
      <thead>
        <tr>
          <th>그림</th>
          <th>이름</th>
          <th>종류</th>
          <th>그림 방식</th>
          <th>지금 단계</th>
          <th>상태</th>
          <th>내보내기</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((entry) => {
          const { id, status, set } = entry
          if (set) return (
            <tr key={id} className="asset-row" onDoubleClick={() => setNav?.openSet(set.setId)}>
              <td><div className="thumb">그림 없음</div></td>
              <td><button type="button" className="name name-link" onClick={() => setNav?.openSet(set.setId)}>{set.name}</button>
                {set.variantOf ? <div className="dim">원본: {set.variantOf}</div> : null}</td>
              <td>{SET_LABEL}</td>
              <td>—</td>
              <td><div className="strong">단계 {set.filled}/4</div><div className="dim">{set.version}판</div></td>
              <td className="lib-state">
                {status?.chip ? <StateChip chip={status.chip} /> : null}
                {status ? <div className="lib-state-text" title={status.text}>{status.text}</div> : null}
              </td>
              <td>{setSentText(set.sent)}</td>
            </tr>
          )
          const { row, actions, design, designUnread } = entry
          const version = available.get(row.assetId)
          const target: OpenTarget = { assetId: row.assetId, stageId: status?.openStageId ?? null }
          return (
            <tr key={id} className="asset-row" onDoubleClick={() => row.problem === null && onOpen(target)}>
              <td>
                <Thumb row={row} />
              </td>
              <td>
                <button type="button" className="name name-link" disabled={row.problem !== null} onClick={() => onOpen(target)}>
                  {row.name}
                </button>
                {row.colorVariant && <span className="variant-task">
                  <button type="button" className="btn btn-sm" aria-label={row.name + ' 할 일'} aria-expanded={taskAsset === row.assetId}
                    onClick={() => setTaskAsset(taskAsset === row.assetId ? null : row.assetId)}>⋯</button>
                  {taskAsset === row.assetId && <span className="variant-task-items">
                    <button className="btn" type="button" disabled={row.colorVariant === 'unconfirmed'} onClick={() => {
                      setTaskAsset(null)
                      onColorVariant(row.assetId)
                    }}>{colorVariantLabel(row.colorVariant)}</button>
                    {row.colorVariant === 'unconfirmed' && <small>확정 그림이 필요합니다.</small>}
                  </span>}
                </span>}
                {design && <div className="dim">
                  {design.label} · <time dateTime={design.at}>{DESIGN_DATE.format(new Date(design.at))}</time>
                </div>}
                {/* Its place while it is read: coming in later it moved the rows below, under a press too (W211). */}
                {designUnread && <div className="dim" style={{ visibility: 'hidden' }}>디자인 읽는 중</div>}
                <div className="dim">
                  {row.profile?.issue ? <details className="lib-profile-issue">
                    <summary><span className="chip chip-changed">{row.profile.issue === 'missing' ? '프로필 없음' : '프로필 읽기 실패'}</span></summary>
                    <div>{row.profile.text}</div>
                  </details> : row.profile?.changed ? <span className="chip chip-changed" title={row.profile.text}>옛 기준</span>
                    : row.profile?.text ?? (row.problem ? '에셋 읽기 실패' : '프로필 없음')}
                  {row.palette ? <> <span className="chip chip-changed" title={row.palette}>팔레트 확인</span></> : null}
                  {justMade.includes(row.assetId) ? ' · 방금 만듦' : ''}
                </div>
                {row.colorVariantSource && <div className="dim">
                  {row.colorVariantSource.available ? <button className="name-link" type="button"
                    onClick={() => onOpen({ assetId: row.colorVariantSource!.assetId, stageId: null })}>{row.colorVariantSource.name}의 색 변형</button>
                    : row.colorVariantSource.name + '의 색 변형'}
                  {row.colorVariant === 'remake' && <> <span className="chip chip-changed">원본에 새 판 있음</span></>}
                </div>}
                {row.profile?.remake ? <button type="button" className="btn btn-sm lib-remake" disabled={!!remake?.busy}
                  onClick={() => onRemake(row.assetId)}>{remake?.assetId === row.assetId && remake.busy ? '만드는 중' : '지금 기준으로 새로 만들기'}</button> : null}
                {remake?.assetId === row.assetId && remake.error ? <div className="hint-warn" role="status">{remake.error}</div> : null}
              </td>
              <td>{row.kindLabel}</td>
              <td>{row.methodLabel}</td>
              <td>
                <div className="strong">{status?.stageLabel ?? row.stageLabel}</div>
                <div className="dim">{status?.stageSub ?? ''}</div>
              </td>
              <td className="lib-state">
                {status?.chip ? <StateChip chip={status.chip} /> : null}
                {/* The short action fits the cell. The tooltip shows the run's original activity line. */}
                <div className="lib-state-text" title={status?.detail ?? status?.text ?? row.stateText}>{status?.text ?? row.stateText}</div>
                {actions.map(({ target, label, kind }) => (
                  <div key={target.stageId}>
                    <button type="button" className="btn btn-sm" onDoubleClick={(e) => e.stopPropagation()}
                      onClick={() => runNav?.open({ target, showResult: kind === 'waiting' })}>
                      {label} · {MOTION_ACTION_WORDS[kind]}
                    </button>
                  </div>
                ))}
                {row.problem ? <div className="dim">{row.problem}</div> : null}
              </td>
              <td>
                {version !== undefined && <label className="lib-pick" onDoubleClick={event => event.stopPropagation()}>
                  <input type="checkbox" aria-label={`${row.name} ${version}판 보내기`} checked={picked.get(row.assetId) === version}
                    onChange={() => toggleSend(row.assetId, version)} />{version}판 선택
                </label>}
                <div title={row.exportText}>{row.exportText === '아직 안 보냄' ? '안 보냄'
                  : row.exportVersion != null && row.exportText === sendCount(row.exportVersion) ? `${row.exportVersion}번 보냄` : row.exportText}</div>
                {!row.migrationState && row.exportDate ? <div className="dim">{sentWhen(row.exportDate)}</div> : null}
              </td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

function Thumb({ row }: { row: AssetRow }): React.JSX.Element {
  if (!row.preview || !row.previewSize) return <div className="thumb">그림 없음</div>
  const scale = fitScale(row.previewSize, THUMB)
  return (
    <div className="thumb">
      <img src={row.preview} alt="" width={row.previewSize.width * scale} height={row.previewSize.height * scale} />
    </div>
  )
}

function formatDate(iso: string): string {
  const d = new Date(iso)
  return `${d.getMonth() + 1}월 ${d.getDate()}일`
}

/** 방금 보냄 for the last ten minutes, the day after that. */
function sentWhen(iso: string): string {
  return Date.now() - new Date(iso).getTime() < 10 * 60_000 ? '방금 보냄' : formatDate(iso)
}

// ── 내보내기 ─────────────────────────────────────────────

type SendItems = ReturnType<typeof unsentVersions>

function ExportCard({ library, unsent, selected, openPicked, onCancel, read, onSent, onSets }: {
  library: LibraryView; unsent: SendItems; selected: SendItems; openPicked: boolean; onCancel: () => void; read: boolean
  onSent: () => Promise<void>; onSets: () => void
}): React.JSX.Element {
  const [busy, setBusy] = useState(false)
  const [request, setRequest] = useState<SendItems | null>(openPicked ? selected : null)
  const [plans, setPlans] = useState<Map<string, { plan?: ExportPreviewResult; details?: SendParts }> | null>(null)
  const checking = !!request && !plans
  const inspect = (items: SendItems | null): void => {
    setPlans(null)
    setRequest(items)
    setSaid(null)
  }
  const runNav = useContext(RunNavContext)
  const [said, setSaid] = useState<{ text: string; failed: boolean; done: number; backgrounds: number } | null>(null)
  const ready = read && !busy
  // W65 리뷰 4: an asset sent on its own stays in the sent list, even once a tileset or set holds it.
  const sent = ready ? library.assets.filter((row) => row.exportVersion != null) : []
  const items = request ?? []
  const confirm = ready && plans && items.length > 0 && items.every(item =>
    unsent.some(current => current.assetId === item.assetId && current.version === item.version))
  const olderMotions = confirm ? items.flatMap((item) => {
    const plan = plans.get(item.assetId)?.plan
    if (!plan?.ok || plan.preview.baseVersion !== item.version) return []
    const motions = plan.preview.rows.filter(({ kind, olderSource, exclusion }) => kind === 'motion' && olderSource && !exclusion)
    return motions.length ? [{ ...item, motions }] : []
  }) : []
  // W65: sets go out from their own screen; the card lists them so an unsent set does not vanish with its members.
  const sets = library.effectSets.filter((set) => set.filled > 0)
  const sentSets = sets.filter((set) => set.sent)
  const unsentSets = sets.filter((set) => !set.sent || set.sent.current === false)

  useEffect(() => {
    if (!request) return
    let live = true
    void Promise.all(request.map(async ({ assetId, kind, version }) => {
      const target = { root: library.root, assetId }
      if (kind !== 'character') {
        const details = await window.aixelExport.inspectSendParts(target, version).catch(() => undefined)
        return [assetId, { details }] as const
      }
      const plan = await window.aixelExport.inspectCharacterSend(target)
        .catch((error: unknown) => ({ ok: false as const, error: error instanceof Error ? error.message : String(error) }))
      return [assetId, { plan, details: plan.ok ? characterParts(plan.preview) : undefined }] as const
    })).then(results => { if (live) setPlans(new Map(results)) })
    return () => { live = false }
  }, [request, library.root])

  const sendAll = async (): Promise<void> => {
    if (!confirm || !plans) return
    setBusy(true)
    inspect(null)
    const failed: string[] = []
    const older: string[] = []
    let backgrounds = 0
    try {
      for (const item of items) {
        const plan = plans.get(item.assetId)?.plan
        if (plan && !plan.ok) {
          failed.push(`${item.name}: ${plan.error}`)
          continue
        }
        if (plan?.ok && plan.preview.baseVersion !== item.version) {
          failed.push(`${item.name}: 보낼 판이 바뀜 · 다시 확인`)
          continue
        }
        const r = await window.aixelExport.sendToGame({ root: library.root, assetId: item.assetId }, item.version, undefined, plan?.preview.expectedVersions, undefined, plans.get(item.assetId)?.details?.stamp)
        if (!r.ok) failed.push(`${item.name}: ${r.error}`)
        else if (item.kind === 'background') backgrounds++
        else if (r.olderSourceMotions?.length) older.push(`${item.name} (${r.olderSourceMotions.join(', ')})`)
      }
      const done = items.length - failed.length
      // 리뷰 10: a send that partly failed never reads as all sent.
      const guide = sentSuccess(backgrounds, done - backgrounds)
      const status = !failed.length ? guide
        : done ? `${done}개 보냄 · ${failed.length}개 보내기 실패 · ${failed.join(' · ')}` : `${failed.length}개 보내기 실패 · ${failed.join(' · ')}`
      const text = failed.length && backgrounds ? `${status} · ${guide}` : status
      setSaid({ text: older.length ? `${text} · 이전 기준으로 확정한 동작 포함 · ${older.join(', ')}` : text, failed: failed.length > 0, done, backgrounds })
      await onSent()
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="card export-card">
      <h2>내보내기</h2>
      <dl className="export-facts">
        <dt>게임에 보낸 것</dt>
        <dd>{!ready ? '읽는 중…' : sent.length || sentSets.length ? [sent.length ? `에셋 ${sent.length}개` : '', sentSets.length ? `묶음 ${sentSets.length}개` : ''].filter(Boolean).join(' · ') : '없음'}</dd>
        <dt>안 보낸 판</dt>
        <dd>{!ready ? '읽는 중…' : unsent.length ? `${unsent.length}개` : '없음'}</dd>
        {sets.length ? <><dt>스킬 그림 묶음</dt>
          <dd>{unsentSets.length ? `안 보냄 ${unsentSets.length}개` : '모두 보냄'} {unsentSets.length ? <button type="button" className="btn" onClick={onSets}>묶음 화면으로</button> : null}</dd></> : null}
      </dl>
      <details className="export-folder">
        <summary>내보내기 폴더 펼쳐 보기</summary>
        <p className="hint mono">{library.root}/exports</p>
        <ul className="export-list">
          {sent.map((row) => (
            <li key={row.assetId}>
              {row.name} · {row.migrationState && row.exportVersion ? sendCount(row.exportVersion) : row.exportText}
            </li>
          ))}
          {unsent.map((item) => (
            <li key={`u-${item.assetId}`} className="dim">
              {item.name} · 보낼 확정 판 있음
            </li>
          ))}
          {sets.map((set) => (
            <li key={`s-${set.setId}`} className={set.sent?.current ? undefined : 'dim'}>
              묶음 {set.name} · {setSentText(set.sent)}
            </li>
          ))}
          {ready && sent.length + unsent.length + sets.length === 0 ? <li className="dim">보낸 에셋 없음</li> : null}
        </ul>
      </details>
      {(confirm ? items : unsent).map(({ assetId, name, roomWarning }) => roomWarning
        ? <p key={assetId} className="hint hint-warn">「{name}」 {roomWarning}</p> : null)}
      {confirm ? <>
        <p className="hint" role="status">확정 판 {items.length}개를 게임에 보냅니다.</p>
        <ul className="lib-send-items">{items.map(({ assetId, name, preview, version }) => {
          const details = plans.get(assetId)?.details
          return <li key={assetId}>
            {preview && <img src={preview} alt="" />}
            <span>{name}{details?.parts.length ? details.parts.map(({ text, changed }, index) =>
              <span key={index}> · {changed ? <strong className="send-changed">{text}</strong> : text}</span>
            ) : ` · ${version}판 · 판 내역 확인 못 함`}
            {details?.note && <span className="hint"> · {details.note}</span>}</span>
          </li>
        })}</ul>
        {olderMotions.length ? <div role="group" aria-label="옛 기준 동작과 함께 보내기">
          <p className="hint hint-warn">옛 기준 동작과 함께 보냅니다.</p>
          <ul>{olderMotions.map(({ assetId, name, motions }) => <li key={assetId}>
            {name} · {motions.map(({ label }) => label).join(', ')}{' '}
            {runNav && <button type="button" className="btn" onClick={() => {
              inspect(null)
              runNav.open({ target: { root: library.root, assetId, stageId: motions[0].stageId } })
            }}>동작 먼저 고치기</button>}
          </li>)}</ul>
        </div> : null}
        <button type="button" className="btn-primary" onClick={() => void sendAll()}>{olderMotions.length ? '그대로 보내기' : `${items.length}개 보내기 확인`}</button>
        <button type="button" className="btn" onClick={() => { inspect(null); if (openPicked) onCancel() }}>취소</button>
      </> : <>
      {ready && !checking && selected.length > 0 && <button type="button" className="btn-primary" onClick={() => inspect(selected)}>선택한 {selected.length}개 보내기</button>}
      <button type="button" className={selected.length ? 'btn' : 'btn-primary'} disabled={!ready || checking || unsent.length === 0} onClick={() => inspect(unsent)}>
        {busy ? '보내는 중…' : !read || checking ? '안 보낸 판 읽는 중…' : unsent.length ? `안 보낸 판 ${unsent.length}개 보내기` : '안 보낸 판 없음'}
      </button></>}
      <p className={said?.failed ? 'hint hint-warn' : 'hint'}>
        {ready ? said?.text ?? (unsent.length ? '확정한 기준 그림·방향 그림·동작을 에셋별로 보냄 · 타일셋에 재질, 스킬 그림 묶음에 이펙트 포함'
          : sent.length + sentSets.length === 0 ? '에셋 확정 필요' : '확정 판 모두 보냄') : null}
      </p>
      {ready && said && said.done > 0 ? <SentNext root={library.root} hint={said.failed && !said.backgrounds} /> : null}
    </section>
  )
}
