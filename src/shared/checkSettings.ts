/**
 * M19 검사 켜고 끄기: which stage checks an asset may turn off, and the shapes the screens and the main process share.
 *
 * A setting key is not a check id: one id can be a block on one kind and a notice on another, and ids carry a pose,
 * direction or frame (`sword.padding`, `n-height`, `effect.time.3`). Each row below names the check ids it covers on
 * which stages. A check that no row covers cannot be turned off, so a new check never goes off unnoticed.
 *
 * The asset's settings are `assets/<id>/check-settings.json` (`CheckSettingsFile`); the library default for new assets
 * is `check-defaults.json` in the library folder, same shape. Plan: check-toggle-plan2.md.
 */

/**
 * When a key may be turned off.
 * - `now`: any time.
 * - `after-test`: once a test run (confirm → send → game import → next stage) proved it safe. Until then the app
 *   reads it as `never`, except with `AIXEL_CHECK_TRIAL=1` (the tests use that to try it).
 * - `never`: an empty, mis-sized or clipped picture, missing output, or a check that reads another version.
 */
export type CheckOffable = 'now' | 'after-test' | 'never'

export type CheckGroupId =
  | 'picture' | 'item-wall' | 'joints' | 'parts' | 'mannequin' | 'directions' | 'look' | 'paint-scene' | 'motion'
  | 'tested' | 'locked'

export const CHECK_GROUPS: readonly { id: CheckGroupId; label: string }[] = [
  { id: 'picture', label: '그림 품질 알림' },
  { id: 'item-wall', label: '아이템·벽 알림' },
  { id: 'joints', label: '관절 알림' },
  { id: 'parts', label: '부위 알림' },
  { id: 'mannequin', label: '모형 알림' },
  { id: 'directions', label: '방향 그림 알림' },
  { id: 'look', label: '다른 모델의 검토' },
  { id: 'paint-scene', label: '그림·장면 알림' },
  { id: 'motion', label: '동작 알림' },
  { id: 'tested', label: '시험 뒤 끌 수 있는 검사' },
  { id: 'locked', label: '끌 수 없는 검사' }
]

export interface CheckSettingDef {
  /** Stored in `off`. Never reused for another check. */
  key: string
  /** Name in the settings list (`색 덩어리`). */
  label: string
  group: CheckGroupId
  /** When a notice row of this key may be turned off; also when a block row may, unless `blocks` says otherwise. */
  offable: CheckOffable
  /** When a block row of this key may be turned off, for keys that are a notice on one kind and a block on another. */
  blocks?: CheckOffable
  /** Stage ids its rows appear on. `*` is any run of characters (`08-parts-*`, `motion:*`). */
  stages: readonly string[]
  /** Check ids it covers, same `*` rule (`*.clusters`, `look-*`). */
  ids: readonly string[]
  /** Asset kinds whose settings list shows it, when a stage id it uses is shared by every kind (`02-pixel`); rows match by `stages`. */
  kinds?: readonly string[]
  /** One line beside it in the settings list (what else goes with it). */
  note?: string
  /** Why it cannot be turned off (`never`) or not yet (`after-test`). */
  why?: string
}

const PIXEL = ['02-pixel', '03-clean', '04-touch']
const KIND = ['05-item', '06-poses', '05-prop', '05-effect', '04-frames']
const TILE = ['02-pixel', '05-material', '05-tileset', '05-wall']
const RIG_PARTS = ['06-parts', '08-parts-*']
// The settings view asks for the whole motion branch as motion:*, while a workbench uses motion-<id>.
const MOTION = ['motion:*', 'motion-*']
const ANY = ['*']
/** The 3D scene method's stages (src/shared/scene.ts); no other graph uses these ids. */
const SCENE = ['01-model', '02-materials', '03-camera', '04-render', '05-motion']
/** `02-pixel` is every kind's; the tile checks on it show for these kinds only (M20 10). */
const TILE_KINDS = ['material', 'tileset', 'wall']
/** Shown for an `after-test` key (끌 수 없는 검사): what turning it off would send to the game. */
const GAME_WHY = {
  edge: '끄면 가장자리에서 잘린 그림이 게임에 그대로 갑니다.',
  feet: '끄면 발이 땅에서 뜨거나 미끄러지는 동작이 게임에 그대로 갑니다.',
  cuts: '끄면 컷마다 키나 자리가 흔들리는 동작이 게임에 그대로 갑니다.'
} as const

export const CHECK_SETTINGS: readonly CheckSettingDef[] = [
  // 그림 품질 알림
  { key: 'height', label: '캐릭터 키', group: 'picture', offable: 'now', stages: PIXEL, ids: ['height'] },
  { key: 'clusters', label: '색 덩어리', group: 'picture', offable: 'now', stages: [...PIXEL, ...KIND], ids: ['clusters', '*.clusters'], note: '끄면 정리 단계의 자동 고침도 꺼집니다' },
  { key: 'density', label: '원본 격자', group: 'picture', offable: 'now', stages: PIXEL, ids: ['density'] },
  { key: 'paletteMatch', label: '팔레트 맞춤', group: 'picture', offable: 'now', stages: ['02-pixel'], ids: ['paletteMatch-*'] },
  { key: 'stray', label: '떨어진 점', group: 'picture', offable: 'now', stages: ANY, ids: ['stray'], note: '끄면 정리 단계의 자동 고침도 꺼집니다' },
  { key: 'strayPixels', label: '둘레와 색이 다른 칸', group: 'picture', offable: 'now', stages: ['03-clean', '04-touch'], ids: ['strayPixels'], note: '끄면 정리 단계의 자동 고침도 꺼집니다' },
  { key: 'outlineCleanup', label: '외곽선 정리', group: 'picture', offable: 'now', stages: ['03-clean'], ids: ['outlineCleanup'], note: '끄면 정리 단계의 자동 고침도 꺼집니다' },
  { key: 'nearColours', label: '거의 같은 색', group: 'picture', offable: 'now', stages: ['03-clean', '04-touch'], ids: ['nearColours'], note: '끄면 정리 제안도 꺼집니다' },
  { key: 'canvasWidened', label: '캔버스 넓힘 안내', group: 'picture', offable: 'now', stages: PIXEL, ids: ['canvasWidened'] },
  // 아이템·벽 알림
  { key: 'weaponScale', label: '무기와 캐릭터 크기', group: 'item-wall', offable: 'now', stages: ['05-item'], ids: ['weaponScale'] },
  { key: 'wallWidth', label: '조각 폭', group: 'item-wall', offable: 'now', stages: ['02-pixel', '05-wall'], ids: ['wallWidth'], kinds: ['wall'] },
  { key: 'wallOutline', label: '조각 윤곽', group: 'item-wall', offable: 'now', stages: ['02-pixel', '05-wall'], ids: ['wallOutline'], kinds: ['wall'] },
  // 관절 알림
  { key: 'boneOnFill', label: '그림 위의 뼈', group: 'joints', offable: 'now', stages: ['05-joints'], ids: ['boneOnFill'] },
  { key: 'offPicture', label: '그림 밖 관절', group: 'joints', offable: 'now', stages: ['05-joints'], ids: ['offPicture'] },
  { key: 'sharedLine', label: '팔다리 구분', group: 'joints', offable: 'now', stages: ['05-joints'], ids: ['sharedLine'] },
  { key: 'boneLength', label: '뼈 길이', group: 'joints', offable: 'now', stages: ['05-joints'], ids: ['boneLength'] },
  { key: 'sides', label: '앞뒤 밝기', group: 'joints', offable: 'now', stages: ['05-joints'], ids: ['sides'] },
  { key: 'modelJoints', label: '모형과 다른 관절', group: 'joints', offable: 'now', stages: ['05-joints'], ids: ['modelJoints'] },
  { key: 'modelOverlap', label: '모형과 그림 겹침', group: 'joints', offable: 'now', stages: ['05-joints'], ids: ['modelOverlap'] },
  // 부위 알림
  { key: 'joints', label: '관절 연결', group: 'parts', offable: 'now', stages: RIG_PARTS, ids: ['joints'] },
  { key: 'misassigned', label: '부위 배정', group: 'parts', offable: 'now', stages: RIG_PARTS, ids: ['misassigned'] },
  { key: 'hidden', label: '가려진 곳', group: 'parts', offable: 'now', stages: RIG_PARTS, ids: ['hidden'] },
  { key: 'fit', label: '관절 맞춤', group: 'parts', offable: 'now', stages: RIG_PARTS, ids: ['fit'] },
  { key: 'emptyParts', label: '빈 부위', group: 'parts', offable: 'now', stages: RIG_PARTS, ids: ['emptyParts'] },
  { key: 'tinyParts', label: '작은 부위', group: 'parts', offable: 'now', stages: RIG_PARTS, ids: ['tinyParts'] },
  { key: 'boneOnPart', label: '부위 위의 뼈', group: 'parts', offable: 'now', stages: RIG_PARTS, ids: ['boneOnPart'] },
  { key: 'stand', label: '기본 자세', group: 'parts', offable: 'now', stages: RIG_PARTS, ids: ['stand'] },
  { key: 'whole', label: '부위 전체', group: 'parts', offable: 'now', stages: RIG_PARTS, ids: ['whole'] },
  { key: 'stub', label: '관절 쪽 끝', group: 'parts', offable: 'now', stages: RIG_PARTS, ids: ['stub'] },
  { key: 'flex', label: '팔다리 굽힘', group: 'parts', offable: 'now', stages: RIG_PARTS, ids: ['flex'] },
  // 모형 알림
  { key: 'mannequin-overlap', label: '그림 위 모형', group: 'mannequin', offable: 'now', stages: ['mannequin'], ids: ['mannequin-overlap'] },
  { key: 'mannequin-top', label: '머리 줄', group: 'mannequin', offable: 'now', stages: ['mannequin'], ids: ['mannequin-top'] },
  { key: 'mannequin-bottom', label: '발 줄', group: 'mannequin', offable: 'now', stages: ['mannequin'], ids: ['mannequin-bottom'] },
  // 방향 그림 알림
  { key: 'directions', label: '방향 그림', group: 'directions', offable: 'now', stages: ['07-directions'], ids: ['directions'], note: '끄면 「방향 검토 요청」을 막습니다' },
  { key: 'flipHand', label: '뒤집는 방향의 손', group: 'directions', offable: 'now', stages: ['07-directions'], ids: ['flipHand'] },
  { key: 'direction-canvas', label: '방향마다 캔버스', group: 'directions', offable: 'now', stages: ['07-directions'], ids: ['*-canvas'] },
  { key: 'direction-height', label: '방향마다 키', group: 'directions', offable: 'now', stages: ['07-directions'], ids: ['*-height'] },
  { key: 'direction-ground', label: '방향마다 발 줄', group: 'directions', offable: 'now', blocks: 'never', stages: ['07-directions'], ids: ['*-ground'] },
  { key: 'direction-palette', label: '방향마다 팔레트', group: 'directions', offable: 'now', stages: ['07-directions'], ids: ['*-palette'] },
  { key: 'direction-alpha', label: '방향마다 반투명 칸', group: 'directions', offable: 'now', stages: ['07-directions'], ids: ['*-alpha'] },
  // 다른 모델의 검토
  { key: 'look', label: '부위 검토', group: 'look', offable: 'now', stages: ['06-parts'], ids: ['look', 'look-*', 'passed-look-*'], note: '끄면 「부위 검토 요청」을 막습니다' },
  // 그림·장면 알림 (C). In the fit stage `paint-edge` asks for a reason to confirm, so it has its own key there (first:
  // the first row that matches wins).
  { key: 'paint-edge-fit', label: '크기 맞춤에서 그림이 가장자리에 닿음', group: 'tested', offable: 'after-test', stages: ['04-fit'], ids: ['paint-edge'], why: GAME_WHY.edge },
  { key: 'paint-edge', label: '그림이 가장자리에 닿음', group: 'paint-scene', offable: 'now', stages: ['03-remove-background'], ids: ['paint-edge'] },
  { key: 'material-unlit', label: '무조명 재질', group: 'paint-scene', offable: 'now', stages: SCENE, ids: ['material-unlit-*'] },
  // 동작 알림 (C): a notice on a model's motion, a block elsewhere.
  { key: 'plan.contact', label: '디딘 점 미끄러짐', group: 'motion', offable: 'now', blocks: 'after-test', stages: MOTION, ids: ['plan.contact'], why: GAME_WHY.feet },
  { key: 'plan.weight', label: '몸 중심을 받칠 발', group: 'motion', offable: 'now', blocks: 'after-test', stages: MOTION, ids: ['plan.weight'], why: GAME_WHY.feet },
  // 시험 뒤 (D): blocks until a test run proves them safe.
  { key: 'floor', label: '바닥 닿음', group: 'locked', offable: 'never', stages: [...PIXEL, ...KIND], ids: ['floor'], why: '게임은 그림 아래 끝을 바닥으로 보고 놓아, 바닥에서 뜬 그림은 떠 보입니다.' },
  { key: 'padding', label: '투명 여백', group: 'picture', offable: 'now', stages: [...PIXEL, ...KIND], ids: ['padding', '*.padding'] },
  // M19d: tried with AIXEL_CHECK_TRIAL=1 (tests/unit/checkTrial.test.ts); floor and padding by the user's call after the game captures.
  { key: 'alpha', label: '반투명 칸', group: 'locked', offable: 'never', stages: [...PIXEL, ...KIND, ...TILE], ids: ['alpha', '*.alpha', 'effect.alpha.*'], why: '끄면 반쯤 비치는 칸이 게임에 그대로 가, 뒤 배경과 섞여 흐리게 보입니다.' },
  { key: 'seams', label: '타일 이음새', group: 'locked', offable: 'never', stages: TILE, ids: ['seams', 'selfSeams', 'mixedSeams', 'neighbours'], kinds: TILE_KINDS, why: '견본에서 만든 재질은 게임에 보낼 때 이음새를 다시 검사해 막습니다. 이음새는 까닭을 적고 확정할 수 있습니다.' },
  { key: 'tileContacts', label: '타일 접합·보호 칸', group: 'locked', offable: 'never', stages: [...PIXEL, '05-tileset', '05-material', '05-wall'], ids: ['tileContacts', 'tileDiagonal', 'tileJoinDrift', 'tileProtected', 'tileStructure'], kinds: TILE_KINDS, why: '이어 붙인 그림과 받아 둔 접합이 같아야 합니다.' },
  { key: 'tile-variants', label: '타일 변형·가장자리·비율', group: 'locked', offable: 'never', stages: TILE, ids: ['variants', 'edges', 'swatchVariants', 'weights', 'variants-upper', 'variants-lower'], kinds: TILE_KINDS, why: '게임에 보낼 때 마무리 검사를 다시 돌려, 꺼 두어도 보내지 못합니다.' },
  { key: 'pose-length', label: '무기 자세 길이·각도', group: 'item-wall', offable: 'now', stages: ['06-poses'], ids: ['*.length', '*.angle', 'lengthSpread'], note: '확정을 막는 검사입니다. 끄면 게임에서 무기가 기준 각도와 다르게 보일 수 있습니다.' },
  { key: 'plan', label: '동작 계획 검사', group: 'tested', offable: 'after-test', stages: MOTION, ids: ['plan.reach', 'plan.ground', 'plan.arc', 'plan.side', 'plan.loop'], why: GAME_WHY.feet },
  { key: 'drawn', label: '동작 그림 검사', group: 'tested', offable: 'after-test', stages: MOTION, ids: ['drawn.placement', 'drawn.ground', 'drawn.height', 'drawn.joints', 'drawn.rigid', 'drawn.turned', 'drawn.keep', 'drawn.clean', 'drawn.palette', 'drawn.jitter', 'drawn.outline'], why: GAME_WHY.cuts },
  // 끌 수 없는 검사: listed so the settings list can say why.
  { key: 'locked.empty', label: '빈 그림', group: 'locked', offable: 'never', stages: ANY, ids: ['body', '*.body', 'paint-empty', 'png-empty*', 'plan.empty'], why: '그림이 비면 다음 단계와 게임이 쓸 그림이 없습니다.' },
  { key: 'locked.size', label: '크기', group: 'locked', offable: 'never', stages: ANY, ids: ['canvas', '*.canvas', 'paint-size', 'png-size*', 'effect.size', 'fits', 'grid', 'masks'], why: '크기가 맞지 않으면 게임과 다음 단계가 그림을 읽지 못합니다.' },
  { key: 'locked.clipped', label: '잘린 그림', group: 'locked', offable: 'never', stages: ANY, ids: ['paint-clipped', 'projection-*', 'mannequin-canvas'], why: '잘린 칸은 되살릴 수 없습니다.' },
  { key: 'locked.frames', label: '프레임 수·시간', group: 'locked', offable: 'never', stages: ANY, ids: ['frame-count', 'effect.count', 'effect.time.*', 'frame-timing*'], why: '게임이 재생할 컷 수와 시간이 틀어집니다.' },
  { key: 'locked.palette', label: '팔레트', group: 'locked', offable: 'never', stages: ANY, ids: ['palette', '*.palette', 'effect.palette.*'], why: '확정할 때 한 번 더 팔레트를 검사합니다.' },
  { key: 'locked.values', label: '게임에 넘기는 값', group: 'locked', offable: 'never', stages: ANY, ids: ['grip', 'poseLength', 'anchor', 'collision', 'light', '*.points', 'pose-points', 'paint-anchor', 'paint-collision', 'paint-light', 'paint-layout-*', 'effect.anchor'], why: '게임이 그 값을 그대로 씁니다.' },
  { key: 'locked.output', label: '보낼 그림 파일', group: 'locked', offable: 'never', stages: ANY, ids: ['design-png', 'finish-run', 'finish-values', 'tileFinish', 'paint-blobs-*', 'png-format*', 'png-decode*', 'png-missing*', 'png-blob*', 'png-unexpected*', 'png-alpha*'], why: '보낼 그림 파일이 없거나 작업본과 다르면 게임에 보낼 것이 없습니다.' },
  { key: 'locked.next', label: '다음 단계 입력', group: 'locked', offable: 'never', stages: ANY, ids: ['rigBody', 'jointsChecked', 'recompose', 'crumbs', 'mannequin'], why: '다음 단계가 이 결과로 돌아갑니다.' },
  { key: 'locked.source', label: '앞 단계와 맞지 않는 판', group: 'locked', offable: 'never', stages: ANY, ids: ['model', 'render-*', 'set-*', 'settings-hash', 'material-*', 'clip-*', 'direction-*'], why: '다른 판이나 모델을 보고 확정하게 됩니다.' }
]

/** `assets/<id>/check-settings.json` and the library's `check-defaults.json`. */
export interface CheckSettingsFile {
  schemaVersion: 1
  /** Keys turned off. Unknown keys stay (a newer app wrote them); keys that may not be off are ignored when read. */
  off: string[]
}

/** What the settings list shows for one asset. */
export interface CheckSettingsView {
  /** Keys off and in effect now (ignored keys left out). */
  off: string[]
  /** Groups of keys that may be turned off now, only those with a stage in this asset's graph. */
  groups: { id: CheckGroupId; label: string; rows: { key: string; label: string; offable: CheckOffable; note?: string }[] }[]
  /** Keys that may not be turned off (now), with why, for the folded 「끌 수 없는 검사」. */
  locked: { key: string; label: string; why: string }[]
  /** The library default for new assets (keys off), or null when the library has none. */
  defaultsOff: string[] | null
}

/** A key turned off on one stage, as the stage view lists it (검사 목록 끝 줄, 확정 안내). */
export interface CheckOffRow {
  key: string
  label: string
}

/** Keys of `view.off` the list shows for this asset; the rest stay saved (another kind's default) but are not counted. */
export function shownOff(view: Pick<CheckSettingsView, 'off' | 'groups'>, keys: readonly string[] = view.off): string[] {
  return keys.filter((key) => view.groups.some(({ rows }) => rows.some((row) => row.key === key)))
}

/**
 * Copies between an asset and the library default only what this asset's list shows: shown keys follow `from`, the rest
 * (another kind's checks) stay as `into` has them now. 「이 설정을 새 에셋 기본으로」 and 「라이브러리 기본으로 맞추기」.
 */
export function withShown(view: Pick<CheckSettingsView, 'off' | 'groups'>, from: readonly string[], into: readonly string[]): string[] {
  const shown = new Set(view.groups.flatMap(({ rows }) => rows.map(({ key }) => key)))
  return [...new Set([...into.filter((key) => !shown.has(key)), ...from.filter((key) => shown.has(key))])]
}

/** 「색 덩어리 꺼 둠」, 「색 덩어리, 캐릭터 키 꺼 둠」, 「색 덩어리 외 2개 꺼 둠」; '' for none. */
export function offSummary(keys: readonly string[]): string {
  const names = keys.map((key) => settingByKey(key)?.label ?? key)
  if (names.length === 0) return ''
  return names.length <= 2 ? `${names.join(', ')} 꺼 둠` : `${names[0]} 외 ${names.length - 1}개 꺼 둠`
}

/**
 * Keys of `off` a new asset of `kind` made by `scene` (3D) or not could show (새 에셋 양식 요약). Without a graph yet, the
 * pixel and 2D side counts every key that is not the 3D stages' only.
 */
export function offForNewAsset(off: readonly string[], kind: string, scene: boolean): string[] {
  const sceneOnly = (def: CheckSettingDef): boolean => def.stages.every((stage) => SCENE.includes(stage))
  return off.filter((key) => {
    const def = settingByKey(key)
    if (!def || (def.kinds && !def.kinds.includes(kind))) return false
    if (!scene) return !sceneOnly(def)
    return def.stages.some((stage) => SCENE.some((id) => globMatch(stage, id))) || (kind === 'character' && def.stages.some((stage) => globMatch(stage, 'motion:*')))
  })
}

const patterns = new Map<string, RegExp>()

/** `*` is any run of characters; everything else is literal. */
export function globMatch(pattern: string, value: string): boolean {
  let regex = patterns.get(pattern)
  if (!regex) {
    regex = new RegExp(`^${pattern.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`)
    patterns.set(pattern, regex)
  }
  return regex.test(value)
}

export function settingAppliesTo(def: CheckSettingDef, stageId: string): boolean {
  return def.stages.some((stage) => globMatch(stage, stageId))
}

/** The row that covers check `checkId` on stage `stageId`, or null (then it cannot be turned off). */
export function checkSettingOf(stageId: string, checkId: string): CheckSettingDef | null {
  return CHECK_SETTINGS.find((def) => settingAppliesTo(def, stageId) && def.ids.some((id) => globMatch(id, checkId))) ?? null
}

/** Check id → setting key on that stage, or null. */
export function checkKeyOf(stageId: string, checkId: string): string | null {
  return checkSettingOf(stageId, checkId)?.key ?? null
}

export function settingByKey(key: string): CheckSettingDef | null {
  return CHECK_SETTINGS.find((def) => def.key === key) ?? null
}

function allowed(rule: CheckOffable, trial: boolean): boolean {
  return rule === 'now' || (rule === 'after-test' && trial)
}

/** Whether `key` may be stored as off (any of its rows may be turned off). `trial`: `AIXEL_CHECK_TRIAL=1`. */
export function keyMayBeOff(key: string, trial = false): boolean {
  const def = settingByKey(key)
  return !!def && (allowed(def.offable, trial) || (!!def.blocks && allowed(def.blocks, trial)))
}

/**
 * Whether a row of check `checkId` at `level` is left out while its key is in `off` on stage `stageId`. A key that is
 * a notice here and a block elsewhere only hides its notice rows until its block rows are proved safe.
 */
export function checkIsOff(stageId: string, check: { id: string; level: 'block' | 'notice' }, off: readonly string[], trial = false): boolean {
  const def = checkSettingOf(stageId, check.id)
  if (!def || !off.includes(def.key)) return false
  return allowed(check.level === 'block' ? def.blocks ?? def.offable : def.offable, trial)
}

/** The key 「이 검사 끄기」 turns off for this row, or null when the row has no button (blocks and locked checks). */
export function rowOffKey(stageId: string, check: { id: string; level: 'block' | 'notice' }, trial = false): string | null {
  const def = checkSettingOf(stageId, check.id)
  if (!def) return null
  return allowed(check.level === 'block' ? def.blocks ?? def.offable : def.offable, trial) ? def.key : null
}

/** Check id patterns to skip on stage `stageId` (`input.json` `skip`); Python matches them with the same `*` rule. */
export function skipPatterns(stageId: string, off: readonly string[], trial = false): string[] {
  return CHECK_SETTINGS.filter((def) => off.includes(def.key) && settingAppliesTo(def, stageId) && allowed(def.offable, trial))
    .flatMap(({ ids }) => ids)
}
