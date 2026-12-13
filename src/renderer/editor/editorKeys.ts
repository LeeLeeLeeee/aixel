import { shortcutKey } from '../common/shortcutKey'

export const TOOL_KEYS = { pencil: 'b', eraser: 'e', picker: 'i', fill: 'g', swap: 'r', select: 'm', finish: '' } as const

type KeyboardTool = keyof typeof TOOL_KEYS
export type DrawingTool = Exclude<KeyboardTool, 'finish'>
export type Popup = 'palette' | 'tools'

const groups = ['도구', '보기', '편집·선택', '컷·재생', '창 닫기'] as const
type ShortcutGroup = typeof groups[number]
type ShortcutAvailability = { multipleCuts: boolean; rigLayers: boolean }

interface ShortcutHelp {
  group: ShortcutGroup
  label: string
  shiftedLabel?: string
}

const availabilityNotes = {
  multipleCuts: '컷이 둘 이상인 단계에서 씁니다.',
  rigLayers: '부위·동작 단계에서 씁니다.'
} satisfies Record<keyof ShortcutAvailability, string>

export const PAN_KEY = 'Space'
export const RIG_LAYERS_KEY = 'Alt'

export interface EditorKey {
  key: string
  code?: string
  mod: boolean
  shift: boolean
  alt: boolean
}

export interface EditorKeyContext {
  popup: Popup | null
  playing: boolean
  comparing: boolean
  hasSelection: boolean
  draggingArea: boolean
  multipleCuts: boolean
}

type EditorKeyAction =
  | { type: 'underlay' | 'showShortcuts' | 'closePopup' | 'stopPlayback' | 'compareWarning' | 'undo' | 'redo' | 'copy' | 'cut'
      | 'fillArea' | 'dither' | 'cancelDrag' | 'deselect' | 'clearArea' | 'clearOutsideArea' }
  | { type: 'togglePopup'; popup: Popup }
  | { type: 'tool'; tool: KeyboardTool }
  | { type: 'paste'; inPlace: boolean }
  | { type: 'flipArea'; axis: 'x' | 'y' }
  | { type: 'moveArea'; dx: number; dy: number }
  | { type: 'stepCut'; step: -1 | 1 }

interface EditorKeyDecision {
  action: EditorKeyAction
  preventDefault?: true
}

interface ShortcutRow {
  key: string
  help: ShortcutHelp | null
  needs?: keyof ShortcutAvailability
  mod?: boolean
  shift?: boolean
  alt?: boolean
}

interface KeyBinding extends ShortcutRow {
  needs?: 'multipleCuts'
  inPopup?: true
  when?: (state: EditorKeyContext) => boolean
  changesCells?: true | 'arrow'
  stopsPlayback?: true
  preventDefault?: true
  run: EditorKeyAction | ((key: EditorKey, state: EditorKeyContext) => EditorKeyAction | null)
}

const unmodified = { mod: false, shift: false, alt: false }
export const TOOL_LABELS: Record<DrawingTool, string> = {
  pencil: '연필', eraser: '지우개', picker: '스포이트', fill: '채우기', swap: '색 바꾸기', select: '사각형 선택'
}
const arrows = [
  { key: 'arrowleft', dx: -1, dy: 0, direction: '왼쪽으로' },
  { key: 'arrowright', dx: 1, dy: 0, direction: '오른쪽으로' },
  { key: 'arrowup', dx: 0, dy: -1, direction: '위로' },
  { key: 'arrowdown', dx: 0, dy: 1, direction: '아래로' }
]
const bindings: KeyBinding[] = [
  { key: 'u', ...unmodified, inPopup: true, run: { type: 'underlay' }, help: { group: '도구', label: '밑바탕 색 따라 칠하기 켜기·끄기' } },
  { key: 'p', ...unmodified, inPopup: true, run: { type: 'togglePopup', popup: 'palette' }, help: { group: '도구', label: '마우스 옆에 팔레트 열기' } },
  { key: 't', ...unmodified, inPopup: true, run: { type: 'togglePopup', popup: 'tools' }, help: { group: '도구', label: '마우스 옆에 도구 열기' } },
  { key: '/', ...unmodified, shift: true, inPopup: true, preventDefault: true, run: { type: 'showShortcuts' },
    help: { group: '보기', label: '단축키 전체 보기' } },
  { key: 'escape', inPopup: true, when: (state) => state.popup !== null, run: { type: 'closePopup' },
    help: { group: '창 닫기', label: '열린 창 닫기' } },
  // Keep the tool lookup for an event with an empty key as well.
  ...(Object.keys(TOOL_KEYS) as KeyboardTool[]).map((tool): KeyBinding => ({
    key: TOOL_KEYS[tool], mod: false, inPopup: true, when: (state) => state.popup !== 'palette', run: { type: 'tool', tool },
    help: tool === 'finish' ? null : { group: '도구', label: TOOL_LABELS[tool] + ' 고르기' }
  })),
  { key: 'z', mod: true, stopsPlayback: true, preventDefault: true, run: ({ shift }) => ({ type: shift ? 'redo' : 'undo' }),
    help: { group: '편집·선택', label: '되돌리기', shiftedLabel: '다시 하기' } },
  { key: 'c', mod: true, run: { type: 'copy' }, help: { group: '편집·선택', label: '고른 영역이나 레이어 복사하기' } },
  { key: 'v', mod: true, changesCells: true, preventDefault: true, run: ({ shift }) => ({ type: 'paste', inPlace: shift }),
    help: { group: '편집·선택', label: '붙여넣기', shiftedLabel: '복사한 자리에 붙여넣기' } },
  { key: 'x', mod: true, changesCells: true, preventDefault: true, run: { type: 'cut' }, help: { group: '편집·선택', label: '고른 영역 잘라내기' } },
  { key: 'h', mod: false, shift: true, changesCells: true, run: { type: 'flipArea', axis: 'x' },
    help: { group: '편집·선택', label: '고른 영역 좌우로 뒤집기' } },
  { key: 'v', mod: false, shift: true, changesCells: true, run: { type: 'flipArea', axis: 'y' },
    help: { group: '편집·선택', label: '고른 영역 위아래로 뒤집기' } },
  { key: 'f', mod: false, shift: true, changesCells: true, run: { type: 'fillArea' },
    help: { group: '편집·선택', label: '고른 영역을 지금 색으로 채우기' } },
  { key: 'd', mod: false, shift: true, changesCells: true, preventDefault: true, run: ({ alt }) => alt ? null : { type: 'dither' },
    help: { group: '편집·선택', label: '두 색 섞기 열기' } },
  ...arrows.map(({ key, dx, dy, direction }): KeyBinding => ({
    key, changesCells: 'arrow', preventDefault: true, run: ({ mod }) => mod ? null : { type: 'moveArea', dx, dy },
    help: { group: '편집·선택', label: `고른 영역이나 레이어를 ${direction} 한 칸 옮기기` }
  })),
  { key: 'escape', mod: false, run: (_, state) => ({ type: state.draggingArea ? 'cancelDrag' : 'deselect' }),
    help: { group: '편집·선택', label: '영역 끌기 취소 또는 선택 풀기' } },
  { key: ',', mod: false, shift: false, needs: 'multipleCuts', run: { type: 'stepCut', step: -1 },
    help: { group: '컷·재생', label: '앞 컷으로 가기' } },
  { key: '.', mod: false, shift: false, needs: 'multipleCuts', run: { type: 'stepCut', step: 1 },
    help: { group: '컷·재생', label: '다음 컷으로 가기' } },
  ...['delete', 'backspace'].map((key): KeyBinding => ({
    key, changesCells: true,
    run: ({ mod, shift }, state) => !mod && state.hasSelection ? { type: shift ? 'clearOutsideArea' : 'clearArea' } : null,
    help: { group: '편집·선택', label: '고른 영역 안쪽 지우기', shiftedLabel: '고른 영역 바깥쪽 지우기' }
  }))
]

const viewGestures: ShortcutRow[] = [
  { key: PAN_KEY, help: { group: '보기', label: '누른 채 끌어 그림판 옮기기' } },
  { key: RIG_LAYERS_KEY, needs: 'rigLayers', help: { group: '보기', label: '누른 채 끌어 부위 레이어 펼쳐 보기' } }
]

const keyNames: Record<string, string> = {
  arrowleft: '←', arrowright: '→', arrowup: '↑', arrowdown: '↓',
  escape: 'Esc', backspace: 'Backspace', delete: 'Delete', [PAN_KEY]: 'Space'
}

function displayKey(key: string, options: { mod?: boolean; shift?: boolean; alt?: boolean }, mac: boolean): string {
  if (key === '/' && options.shift) return '?'
  return [
    options.mod && (mac ? '⌘' : 'Ctrl'),
    options.alt && (mac ? 'Option' : 'Alt'),
    options.shift && 'Shift',
    key === RIG_LAYERS_KEY ? (mac ? 'Option' : 'Alt') : keyNames[key] ?? key.toUpperCase()
  ].filter(Boolean).join(' + ')
}

export function editorShortcutGroups(available: ShortcutAvailability, mac: boolean) {
  const rows = [...bindings, ...viewGestures]
  return groups.map((group) => ({
    group,
    shortcuts: rows.flatMap((row) => {
      const { help, needs, key } = row
      if (!help || help.group !== group) return []
      const note = needs && !available[needs] ? availabilityNotes[needs] : undefined
      const primary = { key: displayKey(key, row, mac), label: help.label, note }
      return help.shiftedLabel
        ? [primary, { key: displayKey(key, { ...row, shift: true }, mac), label: help.shiftedLabel, note }]
        : [primary]
    })
  }))
}

export function resolveEditorKey(key: EditorKey, state: EditorKeyContext): EditorKeyDecision | null {
  // The popup consumes keys before playback and comparison get a chance to stop an edit.
  const pressed = shortcutKey(key)
  const binding = bindings.find((row) =>
    row.key === pressed &&
    (!state.popup || row.inPopup) &&
    (row.mod === undefined || row.mod === key.mod) &&
    (row.shift === undefined || row.shift === key.shift) &&
    (row.alt === undefined || row.alt === key.alt) &&
    (!row.needs || state[row.needs]) &&
    (row.when?.(state) ?? true)
  )
  if (!binding) return null
  // A key can stop playback even when its edit (such as Delete with no selection) can't run.
  if (state.playing && (binding.changesCells || binding.stopsPlayback)) return { action: { type: 'stopPlayback' }, preventDefault: true }
  if (state.comparing && binding.changesCells) {
    return binding.changesCells === 'arrow' ? null : { action: { type: 'compareWarning' } }
  }
  const action = typeof binding.run === 'function' ? binding.run(key, state) : binding.run
  if (!action) return null
  return binding.preventDefault ? { action, preventDefault: true } : { action }
}
