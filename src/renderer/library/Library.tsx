import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CleanupCard } from './CleanupCard'
import { MannequinCard } from './MannequinCard'
import { PaletteCard } from './PaletteCard'
import { PathCard } from '../effects/PathCard'
import { EffectSetCard } from '../effects/EffectSetCard'
import { BACK_FORM_KEY, batchEntries, FRESH_BATCH, keepBatch, keepForm, keepPick, keptForm, pickKey, runBatch, unsentVersions, type BatchDrafts, type BatchOutcome, type BatchRow, type EffectMode, type PickDrafts } from './libraryModel'
import { BatchRows } from './BatchRows'
import { setSentText, type EffectSetSummary } from '../../shared/effectSets'
import type { BodyPlanList, MannequinDocKind } from '../../shared/mannequinLibrary'
import type { AssetOutputChoice } from '../../shared/assetInputs'
import { SENT_SUCCESS, sendCount, type AssetRow, type LibraryResult, type LibraryView } from '../../shared/api'
import { DIRECTION_SET_LABELS, DIRECTION_SETS, directionSetWhy, type DirectionSetName } from '../../shared/rig'
import { paintSettingsProblem } from '../../shared/paint'
import { isAssetRun, type RunView } from '../../shared/runs'
import { gameLabel, NO_PROFILE_DEFAULTS, type StageDefaults, type StageView } from '../../shared/stages'
import { KIND_CARDS, PROP_FINISH_STAGE, PROP_LAYERS_STAGE, type KindId, type M6aKind } from '../../shared/kinds'
import { roomCompatibilityWarning } from '../../shared/profileCompatibility'
import type { EffectTemplate } from '../../shared/effectLayerTemplates'
import { EFFECT_LAYERED_START, EffectLayeredFields, effectLayeredRequestFor, type EffectLayeredChoice } from './EffectLayeredFields'
import { boardForHeight, characterSizeProblem, type CharacterSize, type RigBody } from '../../shared/stageSetup'
import { wordJosa, wordRo } from '../../shared/korean'
import { joinedTilesetWords, tilesetJoinsMaterials } from '../../shared/tileKinds'
import { offForNewAsset, offSummary } from '../../shared/checkSettings'
import { RunChoiceFields, saveTool, useRunChoice } from '../common/RunChoice'
import { RUN_TOOL_LABELS } from '../../shared/runs'
import { EMPTY_KIND_FORM, KindFields, kindSettings, type KindForm } from './KindFields'
import { layeredRequestFor, ONE_PICTURE, PropLayeredFields, type PropLayeredChoice } from './PropLayeredFields'
import type { PropTemplate } from '../../shared/propTemplates'
import { EFFECT_VALUES_METHOD, EFFECT_VALUES_STAGE } from '../../shared/effects/editor'
import type { StartShape } from '../../shared/startShapes'
import { EffectPicture } from '../effects/EffectPicture'
import { openPathEditor } from '../effects/pathNav'
import { useEffectSetNav } from '../effects/effectSetNav'
import { startRequestedValueCandidates } from '../effects/startRequestedValueCandidates'
import { DesignInput, type DesignSelection } from './InputFields'
import { SentNext } from '../common/SentNext'
import { BodyPlanThumb } from './BodyPlanThumb'
import { buildTile, EMPTY_TILE, TileFields, tileKind } from './TileFields'
import { fitScale } from '../common/images'
import { TopBar, useRunQueue } from '../common/TopBar'
import { assetStatus, CHIP_WORDS, filterCounts, nameFromRequest, todoOrder, type AssetStatus, type ChipTone, type FilterKey } from '../stage/words'
import { StateChip } from '../stage/StateChip'
import { useFocusCount, useProfileRefresh } from '../useFocus'
import { SCENE_DIRECTIONS, SCENE_STAGES, type SceneDirectionId, type SceneView } from '../../shared/scene'
import { DIRECTION_WORDS } from '../scene/sceneValues'
import type { PaletteListReply } from '../../shared/palettes'
import { lastPaletteKey, paletteOptions, pickedPalette, propPaletteKey, type PaletteOption } from './paletteField'

const THUMB = { width: 112, height: 72 }
const FILTERS: FilterKey[] = ['all', 'mine', 'work', 'wait', 'changed', 'blocked']

export interface OpenTarget {
  assetId: string
  /** The stage to open, or null for an asset without stages (M1 pictures open in the editor). */
  stageId: string | null
  note?: string
}

/** Stage views per asset, read once per asset and kept up to date from stage changes. */
function useStageViews(library: LibraryView | null): { views: Map<string, StageView[]>; exportStages: Map<string, string>; read: boolean } {
  const [views, setViews] = useState<Map<string, StageView[]>>(new Map())
  /** Per asset, the stage sent to the game (the graph's `exportStage`: 06 부위 for a rig character, else 04 손질). */
  const [exportStages, setExportStages] = useState<Map<string, string>>(new Map())
  /** 사용성 28: the library whose every asset has answered (read or refused), so the rows sort once. */
  const [readFor, setReadFor] = useState<LibraryView | null>(null)
  useEffect(() => {
    if (!library) return
    let live = true
    const asked = library.assets.filter((row) => !row.problem)
    let left = asked.length
    if (left === 0) setReadFor(library)
    for (const row of asked) {
      void window.aixelStages.listStages({ root: library.root, assetId: row.assetId }).then((result) => {
        if (!live) return
        if (result.ok) {
          setViews((map) => new Map(map).set(row.assetId, result.stages))
          if (result.graph.method !== 'picture-set') setExportStages((map) => new Map(map).set(row.assetId, result.graph.exportStage ?? '04-touch'))
        }
      }).finally(() => {
        left -= 1
        if (live && left === 0) setReadFor(library)
      })
    }
    const off = window.aixelStages.onStageChanged((stage) => {
      setViews((map) => {
        const list = map.get(stage.assetId)
        if (!list) return map
        return new Map(map).set(stage.assetId, list.map((s) => (s.def.id === stage.def.id ? stage : s)))
      })
    })
    return () => {
      live = false
      off()
    }
  }, [library])
  return { views, exportStages, read: readFor === library }
}

export interface SketchCharacterFields {
  bodyPlan: { id: string; version: number }
  name: string
  request: string
}

/** 4-5: the library's tabs above the list; the right column keeps only the new-asset form. */
export type LibTab = 'assets' | 'export' | 'palettes' | 'paths' | 'sets' | 'bodies' | 'cleanup'
const LIB_TABS: readonly (readonly [LibTab, string])[] = [
  ['assets', '에셋'], ['export', '내보내기'], ['palettes', '팔레트'], ['paths', '경로'], ['sets', '스킬 그림 묶음'], ['bodies', '몸 틀'], ['cleanup', '정리']
]

export function Library({ result, onResult, onOpen, onOpenDoc, bodies, onOpenBody, onBodiesChanged, onOpenPalette, initialDesign, initialBody, sketchId, initialTab, onSketch }: {
  result: LibraryResult | null; onResult: (r: LibraryResult) => void; onOpen: (t: OpenTarget) => void; onOpenDoc: (kind: MannequinDocKind, id: string) => void
  /** M11b 몸 틀: the library's plans (new characters pick one), opening a user plan, and reading them again. */
  bodies: BodyPlanList | null; onOpenBody: (id: string) => void; onBodiesChanged: () => void
  /** M26: opens 「라이브러리 › 팔레트 › 이름」. */
  onOpenPalette: (paletteId: string) => void
  initialDesign?: DesignSelection
  initialBody?: SketchCharacterFields
  sketchId?: string
  /** W66 (U2): the tab to open on, e.g. 팔레트 when coming back from a palette. */
  initialTab?: LibTab
  onSketch: (id?: string) => void
}): React.JSX.Element {
  const [opening, setOpening] = useState(false)
  // The library opens on its assets; a body sketch in progress opens on 몸 틀, where its panel is.
  const [tab, setTab] = useState<LibTab>(sketchId ? 'bodies' : initialTab ?? 'assets')
  const [filter, setFilter] = useState<FilterKey>('all')
  const [search, setSearch] = useState('')
  /** W65: the 스킬 그림 묶음 tab's 「새 묶음 만들기」 turns the new-asset form to a set. */
  const [askSet, setAskSet] = useState(0)
  // W66 리뷰 1: counts up when the 팔레트 tab imports or removes a palette, so the new-asset form reads its list again.
  const [paletteRev, setPaletteRev] = useState(0)
  const library = result?.ok ? result.library : null
  const { views, exportStages, read } = useStageViews(library)
  const queue = useRunQueue(library?.root ?? null)
  const runs = useMemo<RunView[]>(() => (queue ? [...queue.running, ...queue.waiting, ...queue.recent].filter(isAssetRun) : []), [queue])

  const rows = useMemo(() => {
    if (!library) return []
    return library.assets
      .map((row) => {
        const stages = views.get(row.assetId) ?? []
        const stageStatus = assetStatus(stages, runs.filter((run) => run.target.assetId === row.assetId), row.oldMotions)
        const status = stageStatus && row.migrationState ? { ...stageStatus, chip: null, text: row.stateText } : stageStatus
        return { row, name: row.name, status }
      })
  }, [library, views, runs])
  // 사용성 28: the row order is fixed while the states load (by name, as no state is known), then sorted once when every
  // asset and the run queue have answered. Later state changes keep the order until the library is read again.
  const [order, setOrder] = useState<{ library: LibraryView; ids: string[] } | null>(null)
  const settled = read && queue !== null
  useEffect(() => {
    if (!library || !settled || order?.library === library) return
    setOrder({ library, ids: [...rows].sort(todoOrder).map(({ row }) => row.assetId) })
  }, [library, settled, order, rows])
  const sorted = useMemo(() => {
    const ids = order?.ids ?? []
    const at = (id: string): number => { const i = ids.indexOf(id); return i < 0 ? ids.length : i }
    // Before any order, and for an asset the order does not know yet, by name.
    return [...rows].sort((a, b) => at(a.row.assetId) - at(b.row.assetId) || a.name.localeCompare(b.name, 'ko'))
  }, [rows, order])
  const counts = filterCounts(rows)
  const shown = sorted.filter((r) => (filter === 'all' || r.status?.chip?.tone === filter) && (!search.trim() || r.name.includes(search.trim())))

  const open = async (): Promise<void> => {
    setOpening(true)
    try {
      onResult(await window.aixel.openLibrary())
    } finally {
      setOpening(false)
    }
  }

  return (
    <div className="app">
      <TopBar crumbs={[{ label: '라이브러리' }]} root={library?.root ?? null} />
      <div className="lib-body">
        <main className="page lib-main">
          <div className="page-head">
            <div>
              <h1>{library ? `${library.name} 라이브러리` : '라이브러리'}</h1>
              {/* M52-9: the folder's own name; the whole path only on hover. */}
              <p className="sub" title={library?.root}>{library ? `${library.root.split(/[\/\\]/).filter(Boolean).at(-1) ?? library.root} 폴더 · 에셋 ${library.assets.length}개` : ' '}</p>
            </div>
            <button type="button" className="btn" onClick={() => void open()} disabled={opening}>
              {library ? '다른 라이브러리 열기' : '라이브러리 열기'}
            </button>
          </div>
          {result === null ? <p className="note">라이브러리를 읽는 중입니다…</p> : null}
          {result && !result.ok ? <p className="note">{result.error ? `라이브러리를 열지 못했습니다: ${result.error}` : '아직 연 라이브러리가 없습니다. 에셋을 모아 둘 폴더를 열어 주세요.'}</p> : null}
          {library ? <div className="lib-tabs" role="tablist" aria-label="라이브러리">
            {LIB_TABS.map(([id, label]) => <button key={id} type="button" role="tab" id={`lib-tab-${id}`} aria-selected={tab === id}
              aria-controls="lib-tab-panel" className="lib-tab" onClick={() => setTab(id)}>{id === 'assets' ? `${label} ${library.assets.length}` : label}</button>)}
          </div> : null}
          {library && tab !== 'assets' ? <div id="lib-tab-panel" role="tabpanel" aria-labelledby={`lib-tab-${tab}`} className="lib-tab-panel">
            {tab === 'export' ? <ExportCard library={library} views={views} exportStages={exportStages} onSent={() => void window.aixel.currentLibrary().then(onResult)} /> : null}
            {tab === 'palettes' ? <PaletteCard root={library.root} assets={library.assets.filter((a) => !a.problem)} onOpen={onOpenPalette} onChanged={() => setPaletteRev((n) => n + 1)} /> : null}
            {tab === 'paths' ? <PathCard root={library.root} /> : null}
            {tab === 'sets' ? <EffectSetCard root={library.root} onNew={() => setAskSet((n) => n + 1)} /> : null}
            {tab === 'bodies' ? <MannequinCard root={library.root} onOpen={onOpenDoc} bodies={bodies} onOpenBody={onOpenBody} onBodiesChanged={onBodiesChanged} sketchId={sketchId} onSketch={onSketch} /> : null}
            {tab === 'cleanup' ? <CleanupCard key={JSON.stringify([library.root, library.libraryId])} library={library} /> : null}
          </div> : null}
          {library && tab === 'assets' ? (
            <div id="lib-tab-panel" role="tabpanel" aria-labelledby="lib-tab-assets">
              {/* W65: an empty library has nothing to filter; it shows only how to start. */}
              {library.assets.length > 0 ? <div className="lib-filters">
                <div className="lib-chips" role="group" aria-label="거르기">
                  {FILTERS.map((key) => (
                    <button key={key} type="button" className="filter-chip" aria-pressed={filter === key} onClick={() => setFilter(key)}>
                      {key === 'all' ? '모두' : CHIP_WORDS[key as ChipTone]} {counts[key]}
                    </button>
                  ))}
                </div>
                <span className="hint">할 일이 있는 것부터</span>
                <input className="input lib-search" placeholder="이름으로 찾기" value={search} onChange={(e) => setSearch(e.target.value)} />
              </div> : null}
              {library.assets.length === 0 ? <EmptyLibraryNote root={library.root} /> : null}
              {library.assets.length > 0 && shown.length === 0 ? <p className="note">이 거르기에 맞는 에셋이 없습니다.</p> : null}
              {shown.length > 0 ? <AssetTable rows={shown} onOpen={onOpen} /> : null}
            </div>
          ) : null}
        </main>
        {library ? (
          <aside className="lib-side">
            <NewAsset key={library.root} root={library.root} bodies={bodies} initialDesign={initialDesign} initialBody={initialBody} characters={library.assets.filter((a) => a.kind === 'character' && !a.problem)}
              names={library.assets.filter((a) => !a.problem).map((a) => a.name)} askSet={askSet} paletteRev={paletteRev} onMade={(t) => {
              onOpen(t)
              void window.aixel.currentLibrary().then(onResult)
            }} onMadeMany={() => void window.aixel.currentLibrary().then(onResult)} onBodiesTab={() => setTab('bodies')} />
          </aside>
        ) : null}
      </div>
    </div>
  )
}

/** W65: an empty library says how to start, and which games new assets can be made for (game-workbench connects them). */
function EmptyLibraryNote({ root }: { root: string }): React.JSX.Element {
  const [games, setGames] = useState<StageDefaults[] | null>(null)
  // W66 (L3): read again when the game writes a profile (a new game name) or the window comes back.
  const refresh = useProfileRefresh(root)
  useEffect(() => {
    let live = true
    void window.aixelStageSetup.listProfiles(root).then((r) => live && setGames(r.ok ? r.profiles : []))
    return () => { live = false }
  }, [root, refresh])
  const linked = (games ?? []).map((p) => `${gameLabel(p)}(캐릭터 키 ${p.characterHeight}px)`).join(', ')
  return (
    <div className="note">
      <p>에셋이 없습니다. 오른쪽 「새 에셋 만들기」에서 요청 글을 적어 캐릭터, 아이템, 소품, 이펙트를 만들 수 있습니다.</p>
      <p className="hint">{games === null ? ' ' : linked ? `연결된 게임: ${linked}. 새 에셋은 고른 게임의 칸 크기와 시점에 맞춰 만듭니다.`
        : '연결된 게임이 없습니다. 게임 연결은 game-workbench 게임 설정에서 합니다.'}</p>
    </div>
  )
}

function AssetTable({ rows, onOpen }: { rows: { row: AssetRow; status: AssetStatus | null }[]; onOpen: (t: OpenTarget) => void }): React.JSX.Element {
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
        {rows.map(({ row, status }) => {
          const target: OpenTarget = { assetId: row.assetId, stageId: status?.openStageId ?? null }
          return (
            <tr key={row.assetId} className="asset-row" onDoubleClick={() => row.problem === null && onOpen(target)}>
              <td>
                <Thumb row={row} />
              </td>
              <td>
                <button type="button" className="name name-link" disabled={row.problem !== null} onClick={() => onOpen(target)}>
                  {row.name}
                </button>
                <div className={row.profile?.changed ? 'hint-warn' : 'dim'}>{row.profile?.text ?? (row.problem ? row.assetId.slice(0, 8) : '프로필 없음')}</div>
                {row.palette ? <div className="hint-warn">{row.palette}</div> : null}
              </td>
              <td>{row.kindLabel}</td>
              <td>{row.methodLabel}</td>
              <td>
                <div className="strong">{status?.stageLabel ?? row.stageLabel}</div>
                <div className="dim">{status?.stageSub ?? ''}</div>
              </td>
              <td className="lib-state">
                {status?.chip ? <StateChip chip={status.chip} /> : null}
                {/* W66 (U9): a run's long activity line stays one short line; the whole line on hover. */}
                <div className="lib-state-text" title={status?.text ?? row.stateText}>{status?.text ?? row.stateText}</div>
                {row.problem ? <div className="dim">{row.problem}</div> : null}
              </td>
              <td>
                <div>{row.exportText}</div>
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

function ExportCard({ library, views, exportStages, onSent }: { library: LibraryView; views: Map<string, StageView[]>; exportStages: Map<string, string>; onSent: () => void }): React.JSX.Element {
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState<{ text: string; failed: boolean; done: number } | null>(null)
  // W65 리뷰 4: an asset sent on its own stays in the sent list, even once a tileset or set holds it.
  const sent = library.assets.filter((row) => row.exportVersion != null)
  const unsent = unsentVersions(library, views, exportStages)
  // W65: sets go out from their own screen; the card lists them so an unsent set does not vanish with its members.
  const [sets, setSets] = useState<EffectSetSummary[]>([])
  const focus = useFocusCount()
  useEffect(() => {
    let live = true
    void window.aixelEffectSets.list(library.root).then((r) => live && r.ok && setSets(r.value.filter((set) => set.filled > 0)))
    return () => { live = false }
  }, [library, focus])
  const sentSets = sets.filter((set) => set.sent)
  const unsentSets = sets.filter((set) => !set.sent || set.sent.current === false)

  const sendAll = async (): Promise<void> => {
    setBusy(true)
    setSaid(null)
    const failed: string[] = []
    const older: string[] = []
    try {
      for (const item of unsent) {
        const r = await window.aixelExport.sendToGame({ root: library.root, assetId: item.assetId }, item.version)
        if (!r.ok) failed.push(`${item.name}: ${r.error}`)
        else if (r.olderSourceMotions?.length) older.push(`${item.name} (${r.olderSourceMotions.join(', ')})`)
      }
      const done = unsent.length - failed.length
      // 리뷰 10: a send that partly failed never reads as all sent.
      const status = !failed.length ? SENT_SUCCESS
        : done ? `${done}개를 보냈고 ${failed.length}개는 보내지 못했습니다. ${failed.join(' ')}` : `${failed.length}개를 보내지 못했습니다. ${failed.join(' ')}`
      setSaid({ text: older.length ? `${status} 옛 기준 그림으로 확정한 동작도 함께 보냈습니다. ${older.join(', ')}` : status, failed: failed.length > 0, done })
      onSent()
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="card export-card">
      <h2>내보내기</h2>
      <dl className="export-facts">
        <dt>게임에 보낸 것</dt>
        <dd>{sent.length || sentSets.length ? [sent.length ? `에셋 ${sent.length}개` : '', sentSets.length ? `묶음 ${sentSets.length}개` : ''].filter(Boolean).join(' · ') : '없음'}</dd>
        <dt>안 보낸 판</dt>
        <dd>{unsent.length ? `${unsent.length}개` : '없음'}</dd>
        {sets.length ? <><dt>스킬 그림 묶음</dt>
          <dd>{unsentSets.length ? `안 보냄 ${unsentSets.length}개 · 묶음 화면에서 보냅니다` : '모두 보냄'}</dd></> : null}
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
          {sent.length + unsent.length + sets.length === 0 ? <li className="dim">아직 보낸 것이 없습니다.</li> : null}
        </ul>
      </details>
      {unsent.map(({ assetId, name, roomWarning }) => roomWarning
        ? <p key={assetId} className="hint hint-warn">「{name}」 {roomWarning}</p> : null)}
      <button type="button" className="btn" disabled={busy || unsent.length === 0} onClick={() => void sendAll()}>
        {unsent.length ? `안 보낸 판 ${unsent.length}개 보내기` : '안 보낸 판 없음'}
      </button>
      <p className={said?.failed ? 'hint hint-warn' : 'hint'}>
        {busy ? '보내는 중입니다…' : said?.text ?? (unsent.length ? '확정한 기준 그림, 방향 그림, 동작을 에셋마다 묶어 보냅니다. 타일셋의 재질과 묶음의 이펙트는 타일셋과 묶음에 담겨 갑니다.'
          : sent.length + sentSets.length === 0 ? '에셋을 확정하면 여기서 게임에 보낼 수 있습니다.' : '보낼 수 있는 확정 판을 모두 보냈습니다.')}
      </p>
      {!busy && said && said.done > 0 ? <SentNext root={library.root} hint={said.failed} /> : null}
    </section>
  )
}

// ── 새 에셋 만들기 ─────────────────────────────────────────

const LAST_PROFILE_KEY = 'aixel.newAsset.gameId'
const METHODS = ['픽셀', '가져온 그림 세트', '2D 그림', '3D'] as const
/** 4-2: what each method makes, shown under the picks for the picked one. */
const METHOD_HINTS: Record<(typeof METHODS)[number], string> = {
  픽셀: '픽셀은 정한 칸 수와 팔레트 색으로 그리는 도트 그림입니다. AI 시안을 칸에 맞춰 줄인 뒤 손질합니다.',
  '가져온 그림 세트': '가져온 그림 세트는 이미 있는 PNG 한 장이나 컷 폴더를 그대로 에셋으로 들여옵니다. AI 시안은 받지 않습니다.',
  '2D 그림': '2D 그림은 색과 투명도를 자유롭게 씁니다.',
  '3D': '3D는 GLB 모델을 방향마다 렌더해, 픽셀 에셋이 시작할 그림으로 씁니다.'
}
/** 4-2: the effect ways, each with what it makes. */
const EFFECT_MODES: readonly (readonly [EffectMode, string, string])[] = [
  ['values', '값으로 만들기', '고리, 먼지, 반짝임 같은 모양을 크기와 시간 값으로 만듭니다. 그림 AI 없이 편집기에서 바로 고칩니다.'],
  ['frames', '그림으로 만들기', 'AI 시안에서 시작해 컷마다 그림으로 그립니다. 불꽃이나 연기처럼 모양이 자유로운 이펙트에 맞습니다.'],
  ['layers', '레이어로 만들기', '마법진과 빛 가루처럼 여러 그림을 층으로 겹치고, 층마다 움직임을 줍니다.'],
  ['set', '스킬 그림 묶음', '시전, 날아감, 맞음, 사라짐 이펙트를 한 스킬로 묶어 이어 봅니다.']
]
/**
 * M11b 몸 구조 (design v4 6-4): no part rig, a body plan (사람형 and 네발 as the 두발 and 네발 rigs, the other plans and
 * the library's confirmed ones as a `custom` rig with `meta.bodyPlan`), or 직접 구성 without a 모형.
 */
interface BodyChoice {
  value: string
  label: string
  hint: string
  partRig?: RigBody
  bodyPlan?: { id: string; version: number }
}

function bodyChoices(bodies: BodyPlanList | null, initialBody?: SketchCharacterFields): BodyChoice[] {
  // 리뷰 2, 7: the newest confirmed version that reads, by its own name (not the draft's).
  const plans = (bodies?.items ?? []).flatMap((item) => (item.version !== null && item.confirmed && item.id !== 'humanoid' && item.id !== 'quadruped'
    ? [{ ...item, version: item.version, label: item.confirmed.label, parts: item.confirmed.parts }] : []))
  const pinnedValue = initialBody ? `plan:${initialBody.bodyPlan.id}@${initialBody.bodyPlan.version}` : null
  const pinned: BodyChoice[] = initialBody && pinnedValue && !plans.some(({ id, version }) => `plan:${id}@${version}` === pinnedValue)
    ? [{
      value: pinnedValue, label: `${initialBody.name} ${initialBody.bodyPlan.version}판 (라이브러리)`,
      hint: `${initialBody.name} 몸 틀 ${initialBody.bodyPlan.version}판입니다. 모형으로 관절 단계를 채웁니다.`,
      partRig: 'custom', bodyPlan: initialBody.bodyPlan
    }] : []
  return [
    { value: '', label: '몸 틀 없음 (나중에 더할 수 있음)', hint: '기준 그림을 손질한 뒤 동작을 컷마다 그립니다. 몸 틀은 나중에 단계 화면에서 더할 수 있습니다.' },
    { value: 'biped', label: '사람형 (두발)', hint: '두 다리로 서는 몸입니다. 관절을 잡고 부위를 나눠 동작을 만듭니다.', partRig: 'biped' },
    { value: 'quadruped', label: '네발짐승 (네발)', hint: '네 다리로 서는 몸입니다. 앞다리와 뒷다리 관절을 잡고 부위를 나눕니다.', partRig: 'quadruped' },
    ...plans.map((item): BodyChoice => ({
      value: `plan:${item.id}@${item.version}`, label: item.builtIn ? item.label : `${item.label} ${item.version}판 (라이브러리)`,
      hint: `${item.label} 몸 틀 ${item.version}판, 부위 ${item.parts}개입니다. 모형으로 관절 단계를 채웁니다.`,
      partRig: 'custom', bodyPlan: { id: item.id, version: item.version }
    })),
    ...pinned,
    { value: 'custom', label: '직접 구성 (모형 없음)', hint: '몸의 관절과 부위 구성을 직접 정합니다. 모형 단계는 넣지 않습니다.', partRig: 'custom' }
  ]
}

/** M47: the plan a choice draws as its small picture (none for 몸 틀 없음 and 직접 구성). */
function choicePlan(choice: BodyChoice): { id: string; version: number | null } | null {
  if (choice.bodyPlan) return choice.bodyPlan
  if (choice.value === 'biped') return { id: 'humanoid', version: null }
  if (choice.value === 'quadruped') return { id: 'quadruped', version: null }
  return null
}

const DIRECTION_NAMES = Object.keys(DIRECTION_SETS) as DirectionSetName[]
const DIRECTION_OPTIONS: Record<DirectionSetName | '', { label: string; hint: string }> = {
  '': { label: '만들지 않음', hint: '기준 그림 한 방향만 만듭니다. 나중에 단계 화면의 「방향 그림 더하기」로 더할 수 있습니다.' },
  'top-down': { label: DIRECTION_SET_LABELS['top-down'], hint: '방향 그림 단계에서 위, 오른쪽, 왼쪽 그림을 더 그립니다. 기준 그림은 아래쪽(정면)입니다.' },
  quarter: { label: DIRECTION_SET_LABELS.quarter, hint: '방향 그림 단계에서 오른쪽 위, 왼쪽 아래, 왼쪽 위 그림을 더 그립니다. 기준 그림은 오른쪽 아래입니다.' }
}

const VIEW_WORDS: Record<SceneView, string> = { 'top-down': '탑다운', quarter: '쿼터뷰', side: '옆모습' }

/** W65: a character's profile line names its height; every other kind the cell size and the view it is drawn for. */
function profileText(p: StageDefaults, kind: KindId): string {
  const palette = p.palette ? `팔레트 ${p.palette.length}색` : '팔레트 제안'
  const camera = p.camera ?? (p.view === 'side' ? 'side' : 'top-down')
  const tile = p.tileSize ? `한 칸 ${p.tileSize.width === p.tileSize.height ? p.tileSize.width : `${p.tileSize.width}×${p.tileSize.height}`}px · ` : ''
  const fit = kind === 'character' ? `캐릭터 키 ${p.characterHeight}px` : `${tile}${VIEW_WORDS[camera]}`
  return `${gameLabel(p)}${p.profileVersion ? ` ${p.profileVersion}판` : ''} · ${palette} · ${fit}`
}

/** W65: the form the path editor's 「돌아가기」 comes back to (the editor replaces the library, so the form would reset). */
interface BackForm {
  kind: KindId; effectMode: EffectMode; effectStart: 'direct' | 'template'; request: string; name: string
  /** W66 (At1-2): the palette the person picked before 「선으로 모양 그리기」, given back on 「돌아가기」 (a default is worked out again). */
  palette?: { gameId: string; value: string }
  /** W66 리뷰 8: the start shape picked before 「시작 모양 관리」, given back unless it was removed there. */
  shape?: { id: string; name: string }
}
function takeBackForm(): BackForm | null {
  const raw = sessionStorage.getItem(BACK_FORM_KEY)
  sessionStorage.removeItem(BACK_FORM_KEY)
  if (!raw) return null
  try {
    const form = JSON.parse(raw) as BackForm
    return KIND_CARDS.some((card) => card.id === form.kind) && EFFECT_MODES.some(([id]) => id === form.effectMode) ? form : null
  } catch {
    return null
  }
}

type SizeForm = Record<'width' | 'height' | 'characterHeight', string>
const BOARD_FIELDS = [['width', '가로'], ['height', '세로']] as const

/**
 * W66 (U4): the size typed for this character, null when 「이 캐릭터만 키 따로 정하기」 is off, 'missing' when it is on with no
 * height. The board (그림판) goes along only when typed; half a board is left to `characterSizeProblem` to name.
 */
function sizeFrom(size: SizeForm, own: boolean): CharacterSize | null | 'missing' {
  if (!own) return null
  if (size.characterHeight === '') return 'missing'
  return {
    characterHeight: Number(size.characterHeight),
    ...(size.width === '' ? {} : { width: Number(size.width) }),
    ...(size.height === '' ? {} : { height: Number(size.height) })
  }
}

function NewAsset({ root, bodies, characters, names, onMade, onMadeMany, initialDesign, initialBody, onBodiesTab, askSet, paletteRev }: {
  root: string; bodies: BodyPlanList | null; characters: AssetRow[]; onMade: (t: OpenTarget) => void
  /** W66 (U6a): 「여러 개 한꺼번에」 made some assets; the form stays and the list is read again. */
  onMadeMany: () => void
  /** W65: the library's asset names, to say when the new name is already taken. */
  names: string[]
  initialDesign?: DesignSelection; initialBody?: SketchCharacterFields; onBodiesTab: () => void
  /** W65: counts up when the 스킬 그림 묶음 tab asks for a new set: the form turns to 「이펙트 → 스킬 그림 묶음」. */
  askSet: number
  /** W66 리뷰 1: changes when a palette was imported or removed in the 팔레트 tab. */
  paletteRev: number
}): React.JSX.Element {
  const [back] = useState(() => initialBody || initialDesign ? null : takeBackForm())
  const [kind, setKind] = useState<KindId>(back?.kind ?? 'character')
  const [effectMode, setEffectMode] = useState<EffectMode>(back?.effectMode ?? 'frames')
  const [effectStart, setEffectStart] = useState<'direct' | 'template'>(back?.effectStart ?? 'direct')
  const [shapeId, setShapeId] = useState<string | null>(back?.shape?.id ?? null)
  const backShape = useRef(back?.shape ?? null)
  const [shapeGone, setShapeGone] = useState<string | null>(null)
  const [shapes, setShapes] = useState<StartShape[]>([])
  const [shapeError, setShapeError] = useState<string | null>(null)
  const valueEffect = kind === 'effect' && effectMode === 'values'
  const effectSet = kind === 'effect' && effectMode === 'set'
  // M38: 「레이어로 만들기」 starts at 레이어 편집 with a template; no design run, no method pick.
  const layersEffect = kind === 'effect' && effectMode === 'layers'
  const specialEffect = valueEffect || effectSet || layersEffect
  const [effectChoice, setEffectChoice] = useState<EffectLayeredChoice>(EFFECT_LAYERED_START)
  const [effectTemplate, setEffectTemplate] = useState<EffectTemplate | null>(null)
  const [method, setMethod] = useState<(typeof METHODS)[number]>('픽셀')
  const [glb, setGlb] = useState<string | null>(null)
  const [sceneView, setSceneView] = useState<SceneView>('top-down')
  const [eightDirections, setEightDirections] = useState(false)
  const [sceneBase, setSceneBase] = useState<SceneDirectionId | null>(null)
  const [file, setFile] = useState<string | null>(null)
  const [tileForm, setTileForm] = useState(EMPTY_TILE)
  const [outputs, setOutputs] = useState<AssetOutputChoice[]>([])
  const [selectedDesign, setDesign] = useState<DesignSelection | null>(initialDesign ?? null)
  const [kindForm, setKindForm] = useState<KindForm>(EMPTY_KIND_FORM)
  // M37b: 소품의 「한 장 그림 / 레이어로 만들기」와 고른 템플릿.
  const [propChoice, setPropChoice] = useState<PropLayeredChoice>(ONE_PICTURE)
  const [propTemplate, setPropTemplate] = useState<PropTemplate | null>(null)
  /** W66 (At1-1): the request the picked template filled in, and the template left with that request changed. */
  const [templateText, setTemplateText] = useState<{ name: string; request: string } | null>(null)
  const [templateLeft, setTemplateLeft] = useState<string | null>(null)
  // W66 리뷰 7: what was typed for each kind outlives the form (opening a made asset replaces it); see `keepForm`.
  const [kept] = useState(() => keptForm(root))
  const keptHere = kept.drafts[pickKey({ kind: back?.kind ?? 'character', effectMode: back?.effectMode ?? 'frames' })]
  const [request, setRequest] = useState(back?.request ?? initialBody?.request ?? keptHere?.request ?? '')
  const [name, setName] = useState(back?.name ?? initialBody?.name ?? keptHere?.name ?? '')
  const [profiles, setProfiles] = useState<StageDefaults[]>([])
  const [gameId, setGameId] = useState<string>('')
  const [bodyValue, setBodyValue] = useState(initialBody ? `plan:${initialBody.bodyPlan.id}@${initialBody.bodyPlan.version}` : '')
  const [directionSet, setDirectionSet] = useState<DirectionSetName | ''>('')
  const [mannequin, setMannequin] = useState(!!initialBody)
  const painting = !specialEffect && method === '2D 그림'
  const acceptsPropPicture = kind === 'prop' && method === '픽셀'
  const design = selectedDesign?.propPicture && !acceptsPropPicture ? null : selectedDesign
  const designOutputs = acceptsPropPicture ? outputs : outputs.filter((row) => row.kind !== 'prop' || row.version?.stageId !== PROP_FINISH_STAGE)
  const pick = useRunChoice(painting ? 'none' : 'pair')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [size, setSize] = useState<SizeForm>({ width: '', height: '', characterHeight: '' })
  const [ownHeight, setOwnHeight] = useState(false)
  const [paletteRead, setPaletteRead] = useState<{ focus: number; reply: PaletteListReply } | null>(null)
  // The palette picked for this profile; another profile starts again from its own default.
  const [paletteChoice, setPaletteChoice] = useState<{ gameId: string; value: string; prop?: PaletteOption } | null>(back?.palette ?? null)
  // W66 (At1-6): what was typed for the other kinds, given back on returning to one.
  const [drafts, setDrafts] = useState<PickDrafts>(kept.drafts)
  // W66 (U6a): 「여러 개 한꺼번에」 lines and what each did, kept per kind like the text (리뷰 6).
  const [batch, setBatch] = useState(false)
  const [batches, setBatches] = useState<BatchDrafts>(kept.batches)
  const keptBatch = kept.batches[pickKey({ kind: back?.kind ?? 'character', effectMode: back?.effectMode ?? 'frames' })]
  const [batchRows, setBatchRows] = useState<readonly BatchRow[]>(keptBatch?.rows ?? FRESH_BATCH)
  const [outcomes, setOutcomes] = useState<readonly BatchOutcome[]>(keptBatch?.outcomes ?? [])
  const effectNav = useEffectSetNav()

  useEffect(() => {
    if (!valueEffect || effectStart !== 'template') return
    let active = true
    void window.aixelStartShapes.list(root).then((reply) => {
      if (!active) return
      if (reply.ok) {
        setShapes(reply.value)
        // W66 리뷰 8: a shape picked before 「시작 모양 관리」 and removed there is not swapped for another; the form says so.
        const wanted = backShape.current
        backShape.current = null
        if (wanted && !reply.value.some((shape) => shape.id === wanted.id)) {
          setShapeId(null)
          setShapeGone(wanted.name)
        } else setShapeId((id) => reply.value.some((shape) => shape.id === id) ? id : reply.value[0]?.id ?? null)
        setShapeError(null)
      } else setShapeError(reply.error)
    })
    return () => { active = false }
  }, [root, valueEffect, effectStart])

  // Read again after a refused request: the game may have written a newer profile meanwhile.
  const loadProfiles = useCallback(async (active: () => boolean = () => true): Promise<void> => {
    const r = await window.aixelStageSetup.listProfiles(root)
    if (!active()) return
    if (!r.ok) return setError(`게임 프로필을 읽지 못했습니다: ${r.error}`)
    setProfiles(r.profiles)
    // 1-2: the profile picked last time, so an asset made without opening 「더 정하기」 goes to the same game.
    const last = localStorage.getItem(LAST_PROFILE_KEY)
    setGameId((id) => r.profiles.some((p) => p.gameId === id) ? id
      : last !== null && (last === '' || r.profiles.some((p) => p.gameId === last)) ? last : r.profiles[0]?.gameId ?? '')
  }, [root])
  // M52-7, W65, W66 (At1-6): switching kind or effect way keeps what was typed for the kind left and gives back what was
  // typed for the kind come back to; text never moves to another kind (`keepPick`).
  const switchTo = (to: { kind?: KindId; effectMode?: EffectMode }): void => {
    const kept = keepPick({ kind, effectMode, name, request }, to, drafts)
    const next = kept.pick
    setDrafts(kept.drafts)
    const table = keepBatch(batches, pickKey({ kind, effectMode }), pickKey(next), { rows: batchRows, outcomes })
    setBatches(table.batches)
    setBatchRows(table.now.rows)
    setOutcomes(table.now.outcomes)
    setKind(next.kind)
    setEffectMode(next.effectMode)
    setName(next.name)
    setRequest(next.request)
    setError(null)
  }
  // W66 리뷰 7: the form as it is now, for when it is made again; an asset made from it clears only its own kind's text.
  const hereKey = pickKey({ kind, effectMode })
  useEffect(() => {
    keepForm(root, { drafts: { ...drafts, [hereKey]: { name, request } }, batches: { ...batches, [hereKey]: { rows: batchRows, outcomes } } })
  }, [root, drafts, batches, hereKey, name, request, batchRows, outcomes])
  const madeOne = (target: OpenTarget): void => {
    keepForm(root, { drafts: { ...drafts, [hereKey]: { name: '', request: '' } }, batches: { ...batches, [hereKey]: { rows: batchRows, outcomes } } })
    onMade(target)
  }
  const pickKind = (id: KindId): void => switchTo({ kind: id })
  const saveBackForm = (): void => {
    const shape = shapes.find((s) => s.id === shapeId)
    sessionStorage.setItem(BACK_FORM_KEY, JSON.stringify({
      kind, effectMode, effectStart, request, name,
      ...(paletteChoice?.gameId === gameId ? { palette: { gameId, value: paletteChoice.value } } : {}),
      ...(effectStart === 'template' && shape ? { shape: { id: shape.id, name: shape.name } } : {})
    } satisfies BackForm))
  }
  const pickEffectMode = (id: EffectMode): void => switchTo({ effectMode: id })
  useEffect(() => {
    if (askSet > 0) switchTo({ kind: 'effect', effectMode: 'set' })
  }, [askSet])
  const chooseGame = (id: string): void => {
    localStorage.setItem(LAST_PROFILE_KEY, id)
    setGameId(id)
  }

  const focus = useFocusCount()
  const profileRefresh = useProfileRefresh(root)
  // M19: the library's default check settings a new asset starts from (none: every check on, and no line).
  const [checkDefaults, setCheckDefaults] = useState<string[] | null>(null)
  useEffect(() => {
    let live = true
    void window.aixelStages.libraryCheckDefaults(root).then((r) => live && r.ok && setCheckDefaults(r.off))
    return () => {
      live = false
    }
  }, [root, focus])
  useEffect(() => {
    let active = true
    // The default depends on both lists. Wait for the current profile before enabling the request.
    void Promise.allSettled([window.aixelPalettes.list(root), loadProfiles(() => active)]).then(([palettes, profiles]) => {
      if (!active) return
      if (profiles.status === 'rejected') setError('게임 프로필을 읽지 못했습니다.')
      setPaletteRead({
        focus,
        reply: palettes.status === 'fulfilled' ? palettes.value : { ok: false, error: '팔레트 목록을 읽지 못했습니다.' }
      })
    })
    void window.aixelStageSetup.listAssetOutputs(root).then((result) => {
      if (active && result.ok) setOutputs(result.outputs)
    })
    return () => { active = false }
  }, [loadProfiles, focus, profileRefresh, paletteRev, root])

  const chosen = profiles.find((p) => p.gameId === gameId) ?? null
  const chosenCamera: SceneView = chosen?.camera ?? (chosen?.view === 'top' ? 'top-down' : 'side')
  const paletteList = paletteRead?.focus === focus ? paletteRead.reply : null
  const palettes = paletteList?.ok ? paletteList.value : []
  const linkedId = chosen?.paletteRef?.paletteId
  const inheritedPalette = design?.propPicture ? propPaletteKey(design.choice.version) : null
  const pickedValue = (paletteChoice?.gameId === gameId ? paletteChoice.value : null) ?? inheritedPalette
  const pickedId = pickedValue?.startsWith('lib:') ? pickedValue.slice('lib:'.length) : null
  // W66 리뷰 1: a palette removed in the 팔레트 tab after it was picked here is let go (「고르지 않음」), and the form says so.
  const pickedGone = paletteList?.ok && pickedId && !palettes.some((p) => p.paletteId === pickedId) && !paletteList.unreadable?.includes(pickedId) ? pickedId : null
  let paletteWhy: string | null = null
  if (!paletteList) paletteWhy = '팔레트 목록을 읽는 중입니다…'
  else if (!paletteList.ok) paletteWhy = '팔레트 목록을 읽지 못했습니다. 라이브러리를 다시 열어 주세요.'
  else if (linkedId && !palettes.some((p) => p.paletteId === linkedId)) {
    paletteWhy = `프로필에 연결된 팔레트 ${linkedId}${wordJosa(linkedId, '을', '를')} 읽지 못했습니다.`
  } else if (pickedId && paletteList.unreadable?.includes(pickedId)) {
    paletteWhy = `고른 팔레트 ${pickedId}${wordJosa(pickedId, '을', '를')} 읽지 못했습니다.`
  }
  const propPalettes = acceptsPropPicture ? outputs.map(({ name, version, propPalette }) => ({ name, version, propPalette })) : []
  if (acceptsPropPicture && design?.propPalette && !outputs.some(({ version }) => version && propPaletteKey(version) === inheritedPalette)) {
    const { name, assetId, version } = design.choice
    propPalettes.push({ name: name ?? assetId, version, propPalette: design.propPalette })
  }
  const paletteChoices = paletteOptions(chosen, palettes, valueEffect || layersEffect, propPalettes)
  const savedPropPalette = acceptsPropPicture && paletteChoice?.gameId === gameId ? paletteChoice.prop : undefined
  if (savedPropPalette && !paletteChoices.some(({ value }) => value === savedPropPalette.value)) {
    paletteChoices.splice(paletteChoices.length - 1, 0, savedPropPalette)
  }
  // W66 (U16): with no palette linked to the game, the one last picked for it is picked again, else the library palette
  // most assets use. A value or layered effect keeps its layers' own colors unless a palette is picked.
  const palette = pickedPalette(paletteChoices, pickedGone ? 'none' : pickedValue, localStorage.getItem(lastPaletteKey(gameId)), !(valueEffect || layersEffect))
  const choosePalette = (value: string) => {
    const option = paletteChoices.find((row) => row.value === value)
    setPaletteChoice({ gameId, value, prop: option?.propRef ? option : undefined })
    if (!option?.propRef) localStorage.setItem(lastPaletteKey(gameId), value)
  }
  const unlinkedPalettes = !linkedId && palettes.length > 0 && !!chosen
    ? 'game-workbench 게임 설정 › 게임 팔레트에서 이 게임에 팔레트를 이어 두면 새 에셋마다 그 팔레트가 골라집니다.' : null
  const choices = bodyChoices(bodies, initialBody)
  const pickBody = (value: string): void => {
    const next = choices.find((c) => c.value === value) ?? choices[0]
    setBodyValue(next.value)
    // 9절 1: picking a body plan puts the 모형 stage in; the box stays to take it out.
    setMannequin(next.partRig !== undefined && next.value !== 'custom')
  }
  const body = choices.find((c) => c.value === bodyValue) ?? choices[0]
  const partRig = body.partRig ?? ''
  // A body plan (사람형, 네발 or another) may take the 모형 stage; 직접 구성 and no rig take none.
  const modelable = partRig !== '' && body.value !== 'custom'
  const withModel = mannequin && modelable
  const renderDesign = kind === 'character' && method === '픽셀' && design?.choice.version.stageId === SCENE_STAGES.render ? design : null
  const renderCut = renderDesign?.choice.pick?.design
  const renderPng = renderCut && renderDesign?.set.directions.find(({ id }) => id === renderCut.direction)?.frames[renderCut.frame]?.png
  const chosenShape = effectStart === 'template' ? shapes.find((shape) => shape.id === shapeId) : null
  const defaultName = layersEffect ? (effectChoice.start === 'template' ? effectTemplate?.name : null) ?? '새 레이어 이펙트'
    : valueEffect ? nameFromRequest(request).slice(0, 40) || chosenShape?.name || '새 값 이펙트'
    : nameFromRequest(request) || (renderCut ? `${renderDesign?.choice.name ?? '렌더'} 픽셀` : '')
  const typed = sizeFrom(size, ownHeight)
  // W66 (U5): a typed size the request would refuse says the one value to change before 「만들기」.
  const sizeWhy = typed && typed !== 'missing' ? characterSizeProblem(typed) : null
  const sizeBase = chosen ?? NO_PROFILE_DEFAULTS
  const tile = tileKind(kind) ? buildTile(kind, tileForm, chosen, palette.colors) : null
  // M54: two material sides join into the first 시안 in the app; no AI run, and the request may stay empty.
  const joined = tile?.settings.kind === 'tileset' && tilesetJoinsMaterials(tile.settings.tileset) && tile.inputs.length === 2
    && tileForm.upperAsset && tileForm.lowerAsset ? { upper: tileForm.upperAsset.name, lower: tileForm.lowerAsset.name } : null
  const joinedWords = joined && tile?.settings.kind === 'tileset' ? joinedTilesetWords(joined.upper, joined.lower, tile.settings.tileset.layout) : null
  const madeRequest = request.trim() || joinedWords?.request || ''
  const madeName = name.trim() || defaultName || joinedWords?.name || ''
  // W65 (종합 9): two assets made from like requests got the same name; say so before making, the name stays the person's.
  const sameName = !effectSet && madeName && names.includes(madeName)
    ? `라이브러리에 「${madeName}」${wordJosa(madeName, '이', '가')} 이미 있습니다. 이름을 바꾸면 목록에서 구별하기 쉽습니다.` : null
  // A layered effect keeps only the canvas; its frame fields are fixed (m38 3-1).
  const other = tile ?? (kind === 'character' ? null
    : kindSettings(kind as M6aKind, layersEffect ? { ...kindForm, frameCount: '1', durationMs: '1000', loop: true } : kindForm, chosen))
  const roomWarning = other ? roomCompatibilityWarning(chosen, other.settings) : null
  const typedHeight = typed && typed !== 'missing' ? typed.characterHeight : null
  const typedBoard = typed && typed !== 'missing' && typed.width !== undefined && typed.height !== undefined ? { width: typed.width, height: typed.height } : null
  const autoBoard = boardForHeight(sizeBase, typedHeight ?? sizeBase.characterHeight)
  const currentHeight = typedHeight ?? chosen?.characterHeight ?? NO_PROFILE_DEFAULTS.characterHeight
  const heightHint = typedHeight === null && !chosen ? `게임 프로필을 고르지 않아 기본 키 ${currentHeight}px로 만듭니다.`
    : typedHeight === null && chosen?.referenceHeight === null ? `게임 프로필에 기준 키가 없어 기본 ${currentHeight}px로 만듭니다.`
    : `지금 ${currentHeight}px입니다.`
  const effectPick = layersEffect ? effectLayeredRequestFor(effectChoice, effectTemplate) : { why: null }
  const pickEffectTemplate = useCallback((template: EffectTemplate | null, options?: { refresh: boolean }): void => {
    setEffectTemplate(template)
    if (!template || options?.refresh) return
    setKindForm((form) => ({ ...form, frameWidth: String(template.canvas.width), frameHeight: String(template.canvas.height) }))
    setRequest(template.request)
  }, [])
  const importing = !specialEffect && method === '가져온 그림 세트'
  const modeling = !specialEffect && method === '3D'
  const sceneWhy = kind === 'character' ? null : '3D는 지금 캐릭터만 만들 수 있습니다.'
  const glbFileName = glb?.split(/[\/\\]/).at(-1) ?? ''
  const glbName = glbFileName.replace(/\.glb$/i, '')
  const paintWhy = paintSettingsProblem(kind, other?.settings)
  const layeredProp = kind === 'prop' && method === '픽셀'
  const layeredPick = layeredProp ? layeredRequestFor(propChoice, propTemplate, kindForm.exitFrame) : { why: null }
  // W66 (At1-1): leaving a template (한 장 그림, 빈 레이어 문서, 2D 그림) takes back the request it filled in; a request the
  // person changed stays, with a line saying where it came from.
  const leavePropTemplate = (): void => {
    setPropTemplate(null)
    // 리뷰 2: the template's pill goes off with it, so coming back to 픽셀 asks for a template again.
    setPropChoice((choice) => choice.templateId ? { ...choice, templateId: null } : choice)
    if (!templateText) return
    if (request === templateText.request) setRequest('')
    else if (request.trim()) setTemplateLeft(templateText.name)
    setTemplateText(null)
  }
  const pickPropTemplate = (template: PropTemplate | null): void => {
    if (!template) return leavePropTemplate()
    setPropTemplate(template)
    const { cols, rows, heightAllowance, light } = template.settings
    setKindForm((form) => ({ ...form, cols: String(cols), rows: String(rows), heightAllowance: String(heightAllowance), light: light?.color ?? 'none', lightRange: light?.range ?? form.lightRange, exitFrame: false }))
    setRequest(template.baseRequest)
    setTemplateText({ name: template.name, request: template.baseRequest })
    setTemplateLeft(null)
  }
  const choosePropLayered = useCallback((choice: PropLayeredChoice): void => {
    setPropChoice(choice)
    if (choice.layered) setKindForm((form) => form.exitFrame ? { ...form, exitFrame: false } : form)
  }, [])
  // A kind or setting that rules 2D out puts the choice back on 픽셀, so a disabled pill never stays pressed.
  useEffect(() => {
    if ((painting && paintWhy) || (modeling && sceneWhy)) setMethod('픽셀')
  }, [painting, paintWhy, modeling, sceneWhy])
  // 3D import: a profile's camera fixes the view; without one the person picks it, the direction count and the base.
  const openedView: SceneView = chosen ? chosen.camera ?? (chosen.view === 'side' ? 'side' : 'top-down') : sceneView
  const openedSet = SCENE_DIRECTIONS[openedView].slice(0, openedView === 'side' ? 1 : eightDirections ? 8 : 4) as SceneDirectionId[]
  const openedBase = sceneBase && openedSet.includes(sceneBase) ? sceneBase : openedSet[0]
  // A profile's camera takes precedence over its older view field.
  const topView = chosen ? (chosen.camera === undefined ? chosen.view === 'top' : chosen.camera !== 'side') : false
  const setWhy = (set: DirectionSetName): string | null => (chosen ? directionSetWhy(chosen, partRig !== '', set, withModel) : null)
  const directions = topView && directionSet && setWhy(directionSet) === null ? directionSet : undefined
  const blockedText = topView ? DIRECTION_NAMES.flatMap((set) => {
    const reason = setWhy(set)
    return reason ? [`${DIRECTION_SET_LABELS[set]}${wordJosa(DIRECTION_SET_LABELS[set], '은', '는')} 고를 수 없습니다: ${reason}.`] : []
  }).join(' ') : ''
  // M20 11: the default's keys this kind and method would show; the others stay in the default, not counted here.
  const defaultsOff = offForNewAsset(checkDefaults ?? [], kind, modeling)
  const moreWords = [
    // W65 리뷰 7: the name the asset gets (typed, from the request, or the joined tileset's), first so the one line shows it.
    madeName ? `이름 ${madeName}` : '이름은 요청 글에서',
    ...(painting ? [] : [paletteWhy ? '팔레트 확인 필요' : palette.short]),
    ...(kind === 'character' ? [directions ? DIRECTION_SET_LABELS[directions] : '방향 그림 없음',
      typedHeight === null ? '크기는 기본' : typedBoard ? `키 ${typedHeight}px · 그림판 ${typedBoard.width}×${typedBoard.height}px` : `키 ${typedHeight}px`] : []),
    design ? `시작할 그림 ${design.choice.name ?? ''}`.trim() : '시작할 그림 없음',
    ...(defaultsOff.length ? [`검사 ${offSummary(defaultsOff)}`] : [])
  ].join(' · ')
  // W66 (U6a): the table makes assets the way the one-asset form does with no starting picture: a design run each.
  const batchable = !specialEffect && !importing && !modeling && !design && !joined && !renderCut
  const batchMode = batch && batchable
  const batchPlan = batchEntries(batchRows, nameFromRequest)
  const why = layersEffect ? (busy ? '만드는 중입니다…' : paletteWhy ?? (
    [...madeName].length > 40 ? '이름을 40자까지 적어 주세요.'
      : [...request.trim()].length > 300 ? '요청을 300자까지 적어 주세요.'
      : effectPick.why ?? other?.why ?? null
  )) : valueEffect ? (busy ? '만드는 중입니다…' : paletteWhy ?? (
    [...madeName].length > 40 ? '이름을 40자까지 적어 주세요.'
      : [...request.trim()].length > 300 ? '요청을 300자까지 적어 주세요.'
      : effectStart === 'template' ? shapeError ?? (chosenShape ? null : '시작 모양을 골라 주세요.') : null
  )) : modeling ? (busy ? '모델을 검사하는 중입니다…' : glb ? null : 'GLB 파일을 골라 주세요.')
    : importing ? (busy ? '그림을 읽는 중입니다…' : file ? null : 'PNG나 그림 세트 폴더를 골라 주세요.')
    : (painting ? null : paletteWhy) ?? (batchMode ? batchPlan.why : !madeRequest && !renderCut ? '요청 글을 적어야 만들 수 있습니다.' : null) ?? (
      typed === 'missing' && !other ? '캐릭터 키를 적거나 「이 캐릭터만 키 따로 정하기」를 꺼 주세요.'
        : sizeWhy && !other ? sizeWhy
        : (painting ? paintWhy : null) ?? layeredPick.why ?? other?.why ?? (busy ? '만드는 중입니다…' : design || joined ? null : pick.why)
    )

  // W65 (종합 2): the button says when it calls an AI, and which.
  const makeLabel = layersEffect ? '레이어 이펙트 만들기' : valueEffect ? (request.trim() ? '만들고 Codex 후보 3개 요청' : '값 이펙트 만들기')
    : modeling ? 'GLB 가져오기' : importing ? '그림 세트 가져오기'
    : design || joined ? '에셋 만들기' : `${batchMode ? `${batchPlan.entries.length}개 만들기` : '에셋 만들기'} · ${pick.both ? 'Codex와 agy' : RUN_TOOL_LABELS[pick.choice.tool]}`

  const make = async (): Promise<void> => {
    if (why) return
    setBusy(true)
    setError(null)
    try {
      if (layersEffect && other && effectPick.layered) {
        const made = await window.aixelStageSetup.createAsset({
          root, assetInputs: [], name: madeName, request: request.trim(), gameId: chosen?.gameId ?? null, profileVersion: chosen?.profileVersion,
          settings: other.settings, ...(palette.ref === undefined ? {} : { palette: palette.ref }), layered: effectPick.layered
        })
        if (!made.ok) {
          setError(made.error)
          return void loadProfiles()
        }
        setRequest('')
        setName('')
        madeOne({ assetId: made.assetId, stageId: PROP_LAYERS_STAGE })
        return
      }
      if (valueEffect && other) {
        const description = request.trim()
        const made = await window.aixelStageSetup.createAsset({
          root, name: madeName, request: description, gameId: chosen?.gameId ?? null, profileVersion: chosen?.profileVersion,
          settings: other.settings, method: EFFECT_VALUES_METHOD, palette: palette.ref, startShapeId: chosenShape?.id
        })
        if (!made.ok) {
          setError(made.error)
          return void loadProfiles()
        }
        const note = await startRequestedValueCandidates(root, made.assetId, description)
        setRequest('')
        setName('')
        madeOne({ assetId: made.assetId, stageId: EFFECT_VALUES_STAGE, note })
        return
      }
      if (modeling && glb) {
        const result = await window.aixelScene.importGlb({
          root, file: glb, name: name.trim() || glbName, profileId: chosen?.gameId ?? null,
          view: chosen ? null : sceneView, eightDirections: openedView !== 'side' && eightDirections, baseDirection: openedBase
        })
        if (!result.ok) return setError(result.error)
        setGlb(null)
        setName('')
        madeOne({ assetId: result.value.assetId, stageId: '01-model' })
        return
      }
      if (importing && file) {
        const result = await window.aixelStageSetup.importPictureSet({ root, path: file, name, kind })
        if (!result.ok) return setError(result.error)
        madeOne({ assetId: result.assetId, stageId: '01-import' })
        return
      }
      const made = await makeOne({ name: madeName, request: madeRequest })
      if (!made.ok) {
        setError(made.error)
        return void loadProfiles()
      }
      setRequest('')
      setName('')
      setBodyValue('')
      setMannequin(false)
      setDirectionSet('')
      setSize({ width: '', height: '', characterHeight: '' })
      setOwnHeight(false)
      madeOne({ assetId: made.assetId, stageId: '01-design', note: made.note ?? undefined })
    } finally {
      setBusy(false)
    }
  }

  /** One asset from the form's settings and this name and request, with its design run started (none for a start picture). */
  const makeOne = async (entry: BatchRow): Promise<{ ok: true; assetId: string; note: string | null } | { ok: false; error: string }> => {
    const made = await createOne(entry)
    if (!made.ok) return made
    const started = await startDesign(made.assetId)
    return { ok: true, assetId: made.assetId, note: started.ok ? null : `에셋은 만들었습니다. 시안 요청은 보내지 못했습니다: ${started.error}` }
  }

  const createOne = async (entry: BatchRow): Promise<{ ok: true; assetId: string } | { ok: false; error: string }> => {
    const assetInputs = [...(tile?.inputs ?? []), ...(design ? [design.choice] : [])]
    const asked = { root, assetInputs, name: entry.name, request: entry.request, gameId: chosen?.gameId ?? null, profileVersion: chosen?.profileVersion,
      ...(painting || palette.ref === undefined ? {} : { palette: palette.ref }) }
    const made = other
      ? await window.aixelStageSetup.createAsset({ ...asked, settings: other.settings, ...(painting ? { method: 'paint' } : {}),
        ...(acceptsPropPicture && palette.propRef ? { propPalette: palette.propRef } : {}),
        ...(layeredPick.layered ? { layered: layeredPick.layered } : {}) })
      : await window.aixelStageSetup.createCharacter({ ...asked, size: typed === 'missing' ? null : typed, partRig: partRig || undefined, ...(body.bodyPlan ? { bodyPlan: body.bodyPlan } : {}), directionSet: directions, mannequin: withModel })
    if (!made.ok) return made
    if (!design && !joined) saveTool(pick.choice.tool, pick.offerBoth ? pick.both : undefined)
    return { ok: true, assetId: made.assetId }
  }

  /** The made asset's design run (none for a start picture); 리뷰 3: a batch line asks again with this alone. */
  const startDesign = async (assetId: string): Promise<{ ok: true } | { ok: false; error: string }> => {
    if (design || joined) return { ok: true }
    const started = await window.aixelRuns.startRun({
      target: { root, assetId, stageId: '01-design' },
      task: painting ? { kind: 'method', payload: { kind: 'paint-design', count: 3 } } : { kind: 'stage', design: { count: 3 } },
      worker: { type: 'cli', choice: pick.choice },
      seenDraftHash: null,
      ...(pick.both && !painting ? { withAgy: true } : {})
    })
    return started.ok ? { ok: true } : { ok: false, error: started.error }
  }

  /**
   * W66 (U6a): the table's lines one after another (`runBatch`). The form stays: made lines leave the table, lines that failed
   * stay with the reason under it, and a line whose design request alone failed stays to ask for that again. The design
   * runs wait in the run queue and start as runs free up.
   */
  const makeMany = async (): Promise<void> => {
    if (why || !batchMode) return
    setBusy(true)
    setError(null)
    try {
      const { left, made } = await runBatch(batchPlan.entries, { create: createOne, startDesign }, setOutcomes)
      setBatchRows(left.length ? left : FRESH_BATCH)
      if (left.length) void loadProfiles()
      if (made) onMadeMany()
    } finally {
      setBusy(false)
    }
  }

  const fields = (
    <section className="card">
      <h2>새 에셋 만들기</h2>
      {renderDesign && renderCut && renderPng ? (
        <div className="new-design-preview">
          <img src={renderPng} alt="고른 렌더 그림" />
          <span>{renderDesign.choice.name} · {renderDesign.choice.version.version}판 · {DIRECTION_WORDS[renderCut.direction]} · 컷 {renderCut.frame + 1}</span>
        </div>
      ) : null}
      <div className="field-label">종류</div>
      <div className="pill-row">
        {KIND_CARDS.map((card) => (
          <button key={card.id} type="button" className="pill" aria-pressed={kind === card.id} disabled={card.closedWhy !== null}
            title={card.closedWhy ?? card.examples} onClick={() => pickKind(card.id)}>
            {card.label}
          </button>
        ))}
      </div>
      <p className="hint">
        {`${KIND_CARDS.find((card) => card.id === kind)?.examples ?? ''} 같은 것. `}
      </p>
      {kind === 'effect' ? <>
        <div className="field-label">만드는 법</div>
        <div className="pill-row">
          {EFFECT_MODES.map(([id, label]) =>
            <button key={id} type="button" className="pill" aria-pressed={effectMode === id}
              onClick={() => pickEffectMode(id)}>{label}</button>)}
        </div>
        <p className="hint">{EFFECT_MODES.find(([id]) => id === effectMode)?.[2]}</p>
      </> : null}
      {!specialEffect ? <>
      <div className="field-label">그림 방식</div>
      <div className="pill-row">
        {METHODS.map((m) => {
          const blocked = (m === '3D' && sceneWhy !== null) || (m === '2D 그림' && paintWhy !== null)
          const off = m === '2D 그림' ? paintWhy : m === '3D' ? sceneWhy : null
          // The reason sits under the buttons, not in them, so the button's name stays the method's name.
          return <button key={m} type="button" className="pill" aria-pressed={m === method} disabled={blocked}
            title={off ?? undefined} aria-describedby={off ? `new-method-off-${METHODS.indexOf(m)}` : undefined}
            onClick={() => { if (blocked) return; if (kind === 'prop' && m !== '픽셀') leavePropTemplate(); setMethod(m); setError(null) }}>
            {m}
          </button>
        })}
      </div>
      {/* 4-2: the picked method's words, then why each closed one is closed. */}
      <p className="hint">{METHOD_HINTS[method]}</p>
      {METHODS.map((m) => {
        const off = m === '2D 그림' ? paintWhy : m === '3D' ? sceneWhy : null
        return off ? <p key={m} className="hint">{m} · 꺼짐: <span id={`new-method-off-${METHODS.indexOf(m)}`}>{off}</span></p> : null
      })}
      </> : null}
      {/* W65: the game comes right under the kind, before the request: every way of making but a picture import takes it. */}
      {!importing ? <>
        <label className="field-label" htmlFor="new-profile">게임 프로필</label>
        <select id="new-profile" className="input" value={gameId} onChange={(e) => chooseGame(e.target.value)}>
          {profiles.map((p) => <option key={p.gameId} value={p.gameId ?? ''}>{profileText(p, kind)}</option>)}
          <option value="">고르지 않음</option>
        </select>
        {profiles.length === 0 ? <p className="hint">연결된 게임이 없습니다. 게임 연결은 game-workbench 게임 설정에서 합니다.</p> : null}
        {kind === 'character' && !modeling ? <p className="hint">
          {heightHint}{' '}
          게임 기준 키는 game-workbench 게임 설정에서 바꿉니다. 이 캐릭터만 바꾸려면 「더 정하기」를 여세요.
        </p> : !specialEffect && !modeling && roomWarning ? <p className="hint hint-warn">{roomWarning}</p> : null}
      </> : null}
      {specialEffect ? <>
        {valueEffect ? <>
          <div className="field-label">시작 방법</div>
          <div className="pill-row">
            <button type="button" className="pill" aria-pressed={effectStart === 'direct'} onClick={() => setEffectStart('direct')}>직접 그리기</button>
            <button type="button" className="pill" aria-pressed={effectStart === 'template'} onClick={() => setEffectStart('template')}>템플릿에서 시작</button>
          </div>
          {effectStart === 'template' ? <div className="value-start-shapes" aria-label="시작 모양">
            {shapes.map((shape) => <button key={shape.id} type="button" className="pill" aria-pressed={shape.id === shapeId}
              onClick={() => setShapeId(shape.id)}><EffectPicture layers={shape.layers} palettes={{ game: palette.colors ?? undefined }} />
              <span>{shape.name}{shape.builtin ? '' : ' · 내가 만듦'}</span>
            </button>)}
          </div> : null}
          {effectStart === 'template' && shapeGone && !shapeId ? <p className="hint hint-warn">{`고른 시작 모양 「${shapeGone}」${wordJosa(shapeGone, '이', '가')} 지워져 선택을 풀었습니다. 다시 골라 주세요.`}</p> : null}
          {/* W66 (T1-b): the start shapes are managed where they are picked too (the 스킬 그림 묶음 tab keeps its way in). */}
          {effectStart === 'template' ? <div className="pill-row">
            <button type="button" className="btn btn-sm" disabled={!effectNav} onClick={() => {
              saveBackForm()
              effectNav?.openStartShapes()
            }}>시작 모양 관리</button>
            <span className="hint">이름 바꾸기, 순서, 복제, 지우기. 돌아오면 이 칸이 그대로 있습니다.</span>
          </div> : <><div className="pill-row">
            <button type="button" className="btn" aria-describedby="new-asset-why" disabled={why !== null}
              onClick={() => void make()}>{request.trim() ? '빈 편집기 · Codex 후보 3개 요청' : '빈 편집기'}</button>
            <button type="button" className="btn" aria-describedby="new-asset-why" disabled={why !== null}
              onClick={() => {
                saveBackForm()
                openPathEditor({
                use: 'effectShape', target: {
                  kind: 'valueLayer', assetId: null, name: madeName,
                  newEffect: { gameId: chosen?.gameId ?? null, profileVersion: chosen?.profileVersion, palette: palette.ref, request: request.trim() }
                }
                })
              }}>선으로 모양 그리기</button>
          </div><p id="new-asset-why" className="hint hint-warn why-slot">{error ?? why}</p></>}
        </> : null}
        {layersEffect ? <EffectLayeredFields root={root} choice={effectChoice} width={kindForm.frameWidth} height={kindForm.frameHeight}
          onChange={setEffectChoice} onTemplate={pickEffectTemplate} onSize={({ width, height }) => setKindForm((form) => ({ ...form, frameWidth: width, frameHeight: height }))} /> : null}
        <div className="kind-fields">
          <label>이름 <input className="input" maxLength={40} value={name} placeholder={valueEffect || layersEffect ? defaultName : '템플릿 이름'} onChange={(event) => setName(event.target.value)} /></label>
          {sameName ? <p className="hint hint-warn">{sameName}</p> : null}
          {valueEffect || layersEffect ? <>
            <label>팔레트 <select className="input" value={paletteWhy ? '' : palette.value} disabled={paletteWhy !== null}
              onChange={(event) => choosePalette(event.target.value)}>
              {paletteWhy ? <option value="">팔레트 확인 필요</option> : paletteChoices.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select></label>
            <div className="palette-strip" aria-hidden="true">
              {paletteWhy ? null : palette.colors?.map((color, i) => <span key={i} style={{ background: color }} />)}
            </div>
            <label>{layersEffect ? '요청 글 (선택)' : '말로 요청 (선택)'} <textarea className="input textarea" maxLength={300} value={request}
              placeholder={layersEffect ? '예: 발밑에 푸른 마법진이 돌고 빛 가루가 오른다' : '예: 푸른 불꽃이 튀는 맞은 자리'} onChange={(event) => setRequest(event.target.value)} /></label>
            <p className="hint">{layersEffect ? '레이어마다 그림을 요청할 때 이 글을 같이 보냅니다.' : '요청을 쓰면 Codex가 값 후보 3개를 만듭니다.'}</p>
          </> : null}
        </div>
        {effectSet ? <KindFields kind="effect" form={kindForm} onChange={setKindForm} profile={chosen} characters={characters}
          effectSet={{ root, name, gameId: chosen?.gameId ?? null }} /> : null}
      </> : modeling ? <div className="kind-fields scene-import-fields">
        <label>이름 (비우면 파일 이름)
          <input className="input" value={name} placeholder={glbName || '예: 여우'} onChange={(event) => setName(event.target.value)} />
        </label>
        <div className="pill-row">
          <button type="button" className="btn" onClick={() => void window.aixelScene.chooseGlb().then((path) => { if (path) { setGlb(path); setError(null) } })}>GLB 파일 고르기</button>
        </div>
        <p className="hint">{glb ? <span className="scene-import-filename" title={glbFileName}>{glbFileName}</span> : '자체 포함 glTF 2.0 GLB, 64 MiB까지. FBX나 OBJ는 GLB로 바꿔 가져옵니다.'}</p>
        <details className="new-more">
          <summary>더 정하기 <span className="hint">{VIEW_WORDS[openedView]} · {openedSet.length}방향 · 기준 {DIRECTION_WORDS[openedBase]}</span></summary>
          <div className="kind-fields">
            <label className="field-label" htmlFor="new-3d-view">시점</label>
            <select id="new-3d-view" className="input" value={openedView} disabled={!!chosen}
              onChange={(e) => { setSceneView(e.target.value as SceneView); setSceneBase(null) }}>
              {(Object.keys(VIEW_WORDS) as SceneView[]).map((view) => <option key={view} value={view}>{VIEW_WORDS[view]}</option>)}
            </select>
            <p className="hint">{chosen ? `${gameLabel(chosen)}의 시점(${VIEW_WORDS[openedView]})으로 렌더 카메라를 엽니다.` : '프로필이 없으니 시점을 직접 고릅니다.'}</p>
            <label className="field-label" htmlFor="new-3d-count">방향 수</label>
            <select id="new-3d-count" className="input" value={openedView === 'side' ? '1' : eightDirections ? '8' : '4'} disabled={openedView === 'side'}
              onChange={(e) => { setEightDirections(e.target.value === '8'); setSceneBase(null) }}>
              {openedView === 'side' ? <option value="1">한 방향</option> : <><option value="4">4방향</option><option value="8">8방향</option></>}
            </select>
            <p className="hint">{openedView === 'side' ? '옆모습은 오른쪽을 보는 한 방향만 그립니다.' : '게임의 탑다운·쿼터뷰 등록은 4방향을 씁니다. 8방향은 라이브러리 결과로 보관할 수 있습니다.'}</p>
            <label className="field-label" htmlFor="new-3d-base">기준 방향</label>
            <select id="new-3d-base" className="input" value={openedBase} disabled={openedSet.length < 2} onChange={(e) => setSceneBase(e.target.value as SceneDirectionId)}>
              {openedSet.map((id) => <option key={id} value={id}>{DIRECTION_WORDS[id]} ({id})</option>)}
            </select>
            <p className="hint">{openedSet.length < 2 ? '한 방향이라 그 방향이 기준입니다.' : '다른 에셋의 시작할 그림으로 고를 정지 그림의 방향입니다.'}</p>
          </div>
        </details>
      </div> : importing ? <div className="kind-fields">
        <label>이름 (비우면 파일이나 폴더 이름)
          <input className="input" value={name} onChange={(event) => setName(event.target.value)} />
        </label>
        <div className="pill-row">
          {[false, true].map((folder) => <button key={String(folder)} type="button" className="btn"
            onClick={() => void window.aixelStageSetup.choosePictureSet(folder).then((path) => { if (path) setFile(path) })}>
            {folder ? '그림 세트 폴더 고르기' : 'PNG 한 장 고르기'}
          </button>)}
        </div>
        <p className="hint">{file ? file.split(/[\/\\]/).at(-1) : '폴더는 set.json과 컷 PNG를 담아야 합니다.'}</p>
      </div> : <>
      {batchable ? <div className="pill-row">
        <button type="button" className="btn btn-sm" aria-pressed={batchMode} disabled={busy} onClick={() => { setBatch(!batch); setOutcomes([]) }}>
          {batchMode ? '하나만 만들기' : '여러 개 한꺼번에 만들기'}
        </button>
      </div> : null}
      {batchMode ? <BatchRows rows={batchRows} onChange={setBatchRows} busy={busy} outcomes={outcomes}
        kindLabel={KIND_CARDS.find((card) => card.id === kind)?.label ?? '에셋'} /> : <>
      <label className="field-label" htmlFor="new-name">
        이름 (비우면 {renderCut ? '자동으로 지음' : '요청 글에서 지음'})
      </label>
      <input
        id="new-name"
        className="input"
        placeholder={defaultName ? `비우면 「${defaultName}」${wordRo(defaultName)} 지음` : '예: 고블린 정찰병'}
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      {sameName ? <p className="hint hint-warn">{sameName}</p> : null}
      <label className="field-label" htmlFor="new-request">
        요청 글
      </label>
      <textarea id="new-request" className="input textarea" placeholder={renderCut ? '비우면 고른 그림을 시안으로 넣습니다' : '무엇을 그릴지 한두 문장. 예: 횃불을 든 고블린 정찰병'} value={request} onChange={(e) => setRequest(e.target.value)} />
      </>}
      {templateLeft && request.trim() && kind === 'prop' ? <p className="hint hint-warn">{`템플릿 「${templateLeft}」에서 채운 글을 고쳐 둔 것입니다. ${propChoice.layered && method === '픽셀' ? '빈 레이어 문서' : method === '2D 그림' ? '2D 그림' : '한 장 그림'}에 맞는지 확인해 주세요.`}</p> : null}
      {/* W66 (U8): the game already says the view (a side view faces right), so the request needs only the look. */}
      {kind === 'character' && chosen ? <p className="hint">{`시점은 게임 프로필(${chosenCamera === 'side' ? '옆모습, 오른쪽을 봄' : VIEW_WORDS[chosenCamera]})을 따릅니다. 요청 글에는 생김새만 적습니다.`}</p> : null}
      {kind === 'character' ? (
        <>
          <label className="field-label" htmlFor="new-part-rig">몸 틀</label>
          <select id="new-part-rig" className="input" value={body.value} aria-describedby="new-part-rig-hint new-sketch-hint"
            onChange={(e) => pickBody(e.target.value)}>
            {choices.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
          </select>
          {/* M47: each plan's shape, small; pressing one picks it as the list does. */}
          <div className="body-thumbs" role="group" aria-label="몸 틀 모양">
            {choices.flatMap((c) => {
              const plan = choicePlan(c)
              return plan ? [
                <button key={c.value} type="button" className="body-thumb-pick" aria-pressed={c.value === body.value} title={c.label} onClick={() => pickBody(c.value)}>
                  <BodyPlanThumb id={plan.id} version={plan.version} label={c.label} />
                  <span className="body-thumb-name">{c.label.replace(/ \(라이브러리\)$/, '')}</span>
                </button>
              ] : []
            })}
          </div>
          <p className="hint body-hint" id="new-part-rig-hint">{body.hint}</p>
          <p className="hint" id="new-sketch-hint">원하는 몸이 없으면 라이브러리 「몸 틀」 탭의 「그림으로 새 몸 틀」로 만듭니다. <button type="button" className="link-btn" onClick={onBodiesTab}>몸 틀 탭 열기</button></p>
          <label className="check-line body-check">
            <input type="checkbox" checked={withModel} disabled={!modelable} onChange={(e) => setMannequin(e.target.checked)} />
            {modelable ? '모형 단계 넣기' : '모형 단계 넣기 (몸 틀을 먼저 고르세요)'}
            <span className="hint body-check-hint">{modelable ? '손질 단계 다음에 3D 모형을 그림에 맞춥니다' : '3D 모형으로 자세를 잡아 동작을 만드는 단계입니다'}</span>
          </label>
        </>
      ) : null}
      {tileKind(kind) ? <TileFields kind={kind} form={tileForm} onChange={setTileForm} profile={chosen} outputs={outputs} />
        : kind !== 'character' ? (<>
        {layeredProp ? <PropLayeredFields root={root} choice={propChoice} onChange={choosePropLayered} onTemplate={pickPropTemplate} /> : null}
        <KindFields kind={kind as M6aKind} form={kindForm} onChange={setKindForm} profile={chosen} characters={characters} layered={layeredProp && propChoice.layered} />
      </>) : null}
      <details className="new-more">
        <summary>더 정하기 <span className="hint" title={moreWords}>{moreWords}</span></summary>
      <p className="hint profile-hint">
        {painting ? '2D 그림은 팔레트 제한 없이 만듭니다. 게임에 맞출 출력 크기는 위 칸에서 정합니다.' : kind === 'prop' || tileKind(kind)
          ? '색은 아래 팔레트 칸에서 정합니다. 한 칸 크기와 시점은 위에서 확인하세요.' : kind !== 'character'
          ? chosen ? `${gameLabel(chosen)} 프로필의 시점을 따릅니다. 색은 아래 팔레트 칸, 크기는 위 칸에서 정합니다.` : '프로필 없이 만듭니다. 색은 아래 팔레트 칸, 크기는 위 칸에서 정합니다.'
          : chosen
            ? `기본 그림판은 ${chosen.canvas.width}×${chosen.canvas.height}px입니다. 가로로 긴 몸이면 픽셀 단계가 키는 그대로 두고 그림판을 8px 단위로 넓힙니다. 프로필${chosen.profileVersion ? `(${chosen.profileVersion}판)` : ''}은 에셋 안에 복사해 두고, 라이브러리의 게임 규칙이 바뀌면 에셋 화면에 알립니다.`
            : `기본 그림판은 ${NO_PROFILE_DEFAULTS.canvas.width}×${NO_PROFILE_DEFAULTS.canvas.height}px입니다. 가로로 긴 몸이면 픽셀 단계가 키는 그대로 두고 그림판을 8px 단위로 넓힙니다.`}
      </p>
      {painting ? null : <>
        <label className="field-label" htmlFor="new-palette">팔레트</label>
        <select id="new-palette" className="input" value={paletteWhy ? '' : palette.value} disabled={paletteWhy !== null} aria-describedby="new-palette-hint"
          onChange={(e) => choosePalette(e.target.value)}>
          {paletteWhy ? <option value="">팔레트 확인 필요</option>
            : paletteChoices.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
        <div className="palette-strip" aria-hidden="true">
          {paletteWhy ? null : palette.colors?.map((color, i) => <span key={`${i}-${color}`} style={{ background: color }} />)}
        </div>
        <p className="hint" id="new-palette-hint">{paletteWhy ?? (palette.colors
          ? [`${palette.colors.length}색. 시안을 이 색으로 바꾸고, 에셋에 이 색 목록을 복사해 둡니다.`, palette.note].filter(Boolean).join(' ')
          : '팔레트 없이 만듭니다. 픽셀 단계가 고른 시안에서 색을 제안합니다.')}{pickedGone && !paletteWhy ? ' 고른 팔레트가 팔레트 탭에서 지워져 선택을 풀었습니다.' : ''}{unlinkedPalettes && !paletteWhy ? ` ${unlinkedPalettes}` : ''}</p>
      </>}
      {defaultsOff.length ? <p className="hint">검사: 라이브러리 기본으로 시작 · {offSummary(defaultsOff)}</p> : null}
      {kind === 'character' ? (
        <div className="kind-fields">
          <label className="field-label" htmlFor="new-directions">방향 세트</label>
          <select id="new-directions" className="input" value={directions ?? ''} disabled={!topView} aria-describedby="new-directions-hint"
            onChange={(e) => setDirectionSet(e.target.value as DirectionSetName | '')}>
            {Object.entries(DIRECTION_OPTIONS).map(([value, { label }]) => (
              <option key={value} value={value} disabled={value !== '' && setWhy(value as DirectionSetName) !== null}>{label}</option>
            ))}
          </select>
          <p className="hint" id="new-directions-hint">
            {topView ? [DIRECTION_OPTIONS[directions ?? ''].hint, blockedText].filter(Boolean).join(' ') : `${chosen ? '옆모습 게임은' : '프로필 없이 만드는 캐릭터는'} 방향 세트를 쓰지 않아 고를 수 없습니다.`}
          </p>
          {/* W66 (U4): the height comes first, named as what it is; the board is folded under it and follows the height. */}
          <label className="check-line">
            <input type="checkbox" checked={ownHeight} onChange={(e) => setOwnHeight(e.target.checked)} /> 이 캐릭터만 키 따로 정하기
          </label>
          {ownHeight ? <div className="size-own">
            <label className="size-field">
              <span className="hint">캐릭터 키 (px)</span>
              <input className="input input-sm" inputMode="numeric" aria-label="캐릭터 키 (px)" placeholder={String(sizeBase.characterHeight)}
                value={size.characterHeight} onChange={(e) => setSize({ ...size, characterHeight: e.target.value.replace(/[^0-9]/g, '') })} />
            </label>
            <p className="hint">{`발끝부터 머리끝까지 길이. ${chosen ? '게임' : '기본'} 기준은 ${sizeBase.characterHeight}px입니다.`}</p>
            <details className="size-board">
              <summary>그림판 가로·세로 (px) <span className="hint">{typedBoard ? `${typedBoard.width}×${typedBoard.height}px` : size.width || size.height ? '반만 적음' : '비움'}</span></summary>
              <div className="size-row size-row-2">
                {BOARD_FIELDS.map(([key, label]) => (
                  <label key={key} className="size-field">
                    <span className="hint">{label}</span>
                    <input className="input input-sm" inputMode="numeric" aria-label={`그림판 ${label} (px)`} placeholder={String(autoBoard[key])}
                      value={size[key]} onChange={(e) => setSize({ ...size, [key]: e.target.value.replace(/[^0-9]/g, '') })} />
                  </label>
                ))}
              </div>
              <p className="hint">캐릭터가 들어가는 빈 종이. 비우면 키에 맞춰 여유를 둡니다.</p>
            </details>
            <p className={sizeWhy ? 'hint hint-warn' : 'hint'}>{sizeWhy ?? (typedHeight === null ? '캐릭터 키를 적어 주세요.'
              : typedBoard ? `적은 그림판 ${typedBoard.width}×${typedBoard.height}px을 그대로 씁니다. 몸이 길어도 픽셀 단계가 그림판을 넓히지 않습니다.`
              : `키 ${typedHeight}px, 그림판 ${autoBoard.width}×${autoBoard.height}px로 만듭니다. 몸이 길면 픽셀 단계가 그림판을 넓힙니다.`)}</p>
          </div> : null}
        </div>
      ) : null}
      {/* W60n (리뷰 3): a palette the person picked stays; only an unpicked one follows the start prop's palette. */}
      <DesignInput outputs={designOutputs} selected={design} onChange={setDesign} />
      </details>
      {!design && !joined ? <RunChoiceFields pick={pick} toolLabel="시안을 그릴 AI" toolId="new-tool" /> : null}
      </>}
    </section>
  )
  return (
    <>
      <div className="lib-side-scroll">
        {fields}
      </div>
      {!effectSet && (!valueEffect || effectStart !== 'direct') ? <div className="new-asset-actions">
        <div className="card">
          <button type="button" className="btn-primary" aria-describedby="new-asset-why" disabled={why !== null} onClick={() => void (batchMode ? makeMany() : make())}>
            {makeLabel}
          </button>
          <p id="new-asset-why" className={error || (why && !busy) ? 'hint hint-warn why-slot' : 'hint why-slot'}>{error ?? why ?? (layersEffect ? '만들면 바로 레이어 편집으로 갑니다.' : valueEffect ? '' : modeling ? '가져온 뒤 모델 단계에서 앞, 위, 바닥을 맞춥니다.' : importing ? '가져온 뒤 첫 단계에서 그림을 확인하고 확정합니다.' : design ? '고른 그림을 디자인 단계의 시안으로 넣습니다.' : joined ? '두 재질을 섬 모양대로 합친 시안을 바로 만듭니다. 경계를 다듬고 싶으면 디자인 단계에서 AI에게 맡깁니다.' : batchMode ? '줄마다 에셋을 만들고 시안 3장씩 요청합니다. 실행은 차례로 시작합니다.' : '만들면 디자인 단계의 시안 3장부터 받습니다.')}</p>
        </div>
      </div> : null}
    </>
  )
}
