import { shortcutKey } from '../common/shortcutKey'

export const TOOL_KEYS = { pencil: 'b', eraser: 'e', picker: 'i', fill: 'g', swap: 'r', select: 'm', finish: '' } as const

type KeyboardTool = keyof typeof TOOL_KEYS
export type DrawingTool = Exclude<KeyboardTool, 'finish'>
export type Popup = 'palette' | 'tools'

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
  | { type: 'underlay' | 'closePopup' | 'stopPlayback' | 'compareWarning' | 'undo' | 'redo' | 'copy' | 'cut'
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

interface KeyBinding {
  key: string
  mod?: boolean
  shift?: boolean
  alt?: boolean
  inPopup?: true
  when?: (state: EditorKeyContext) => boolean
  changesCells?: true | 'arrow'
  stopsPlayback?: true
  preventDefault?: true
  run: EditorKeyAction | ((key: EditorKey, state: EditorKeyContext) => EditorKeyAction | null)
}

const unmodified = { mod: false, shift: false, alt: false }
const arrows = { arrowleft: [-1, 0], arrowright: [1, 0], arrowup: [0, -1], arrowdown: [0, 1] }
const bindings: KeyBinding[] = [
  { key: 'u', ...unmodified, inPopup: true, run: { type: 'underlay' } },
  { key: 'p', ...unmodified, inPopup: true, run: { type: 'togglePopup', popup: 'palette' } },
  { key: 't', ...unmodified, inPopup: true, run: { type: 'togglePopup', popup: 'tools' } },
  { key: 'escape', inPopup: true, when: (state) => state.popup !== null, run: { type: 'closePopup' } },
  // Keep the tool lookup for an event with an empty key as well.
  ...(Object.keys(TOOL_KEYS) as KeyboardTool[]).map((tool): KeyBinding => ({
    key: TOOL_KEYS[tool], mod: false, inPopup: true, when: (state) => state.popup !== 'palette', run: { type: 'tool', tool }
  })),
  { key: 'z', mod: true, stopsPlayback: true, preventDefault: true, run: ({ shift }) => ({ type: shift ? 'redo' : 'undo' }) },
  { key: 'c', mod: true, run: { type: 'copy' } },
  { key: 'v', mod: true, changesCells: true, preventDefault: true, run: ({ shift }) => ({ type: 'paste', inPlace: shift }) },
  { key: 'x', mod: true, changesCells: true, preventDefault: true, run: { type: 'cut' } },
  { key: 'h', mod: false, shift: true, changesCells: true, run: { type: 'flipArea', axis: 'x' } },
  { key: 'v', mod: false, shift: true, changesCells: true, run: { type: 'flipArea', axis: 'y' } },
  { key: 'f', mod: false, shift: true, changesCells: true, run: { type: 'fillArea' } },
  { key: 'd', mod: false, shift: true, changesCells: true, preventDefault: true, run: ({ alt }) => alt ? null : { type: 'dither' } },
  ...Object.entries(arrows).map(([key, [dx, dy]]): KeyBinding => ({
    key, changesCells: 'arrow', preventDefault: true, run: ({ mod }) => mod ? null : { type: 'moveArea', dx, dy }
  })),
  { key: 'escape', mod: false, run: (_, state) => ({ type: state.draggingArea ? 'cancelDrag' : 'deselect' }) },
  { key: ',', mod: false, shift: false, when: (state) => state.multipleCuts, run: { type: 'stepCut', step: -1 } },
  { key: '.', mod: false, shift: false, when: (state) => state.multipleCuts, run: { type: 'stepCut', step: 1 } },
  ...['delete', 'backspace'].map((key): KeyBinding => ({
    key, changesCells: true,
    run: ({ mod, shift }, state) => !mod && state.hasSelection ? { type: shift ? 'clearOutsideArea' : 'clearArea' } : null
  }))
]

export function resolveEditorKey(key: EditorKey, state: EditorKeyContext): EditorKeyDecision | null {
  // The popup consumes keys before playback and comparison get a chance to stop an edit.
  const pressed = shortcutKey(key)
  const binding = bindings.find((row) =>
    row.key === pressed &&
    (!state.popup || row.inPopup) &&
    (row.mod === undefined || row.mod === key.mod) &&
    (row.shift === undefined || row.shift === key.shift) &&
    (row.alt === undefined || row.alt === key.alt) &&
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
