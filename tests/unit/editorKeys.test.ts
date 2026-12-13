import { describe, expect, it } from 'vitest'
import { resolveEditorKey, type EditorKey, type EditorKeyContext } from '../../src/renderer/editor/editorKeys'
import { shortcutKey } from '../../src/renderer/common/shortcutKey'

const idle: EditorKeyContext = {
  popup: null,
  playing: false,
  comparing: false,
  hasSelection: false,
  draggingArea: false,
  multipleCuts: false
}

type Action = NonNullable<ReturnType<typeof resolveEditorKey>>['action']

function press(key: string, modifiers: Partial<Omit<EditorKey, 'key'>> = {}, context: Partial<EditorKeyContext> = {}) {
  return resolveEditorKey({ key, mod: false, shift: false, altKey: false, ...modifiers }, { ...idle, ...context })
}

describe('editor shortcuts', () => {
  it.each([
    ['ㅠ', 'KeyB', false, false, { type: 'tool', tool: 'pencil' }],
    ['ㅋ', 'KeyZ', true, false, { type: 'undo' }],
    ['ㅋ', 'KeyZ', true, true, { type: 'redo' }]
  ] as const)('uses the physical key %s / %s with Korean input', (key, code, mod, shift, action) => {
    const event = { key, code, mod, shift, altKey: false }
    expect(resolveEditorKey(event, idle)?.action).toEqual(action)
  })

  it.each([
    ['!', 'Digit1', '1'],
    ['?', 'Slash', '/'],
    ['<', 'Comma', ','],
    ['>', 'Period', '.'],
    ['Escape', 'Escape', 'escape'],
    ['B', '', 'b']
  ])('reads %s / %s as %s', (key, code, expected) => {
    expect(shortcutKey({ key, code })).toBe(expected)
  })

  it.each<[string, Partial<EditorKey>, Action, boolean]>([
    ['u', {}, { type: 'underlay' }, false],
    ['p', {}, { type: 'togglePopup', popup: 'palette' }, false],
    ['t', {}, { type: 'togglePopup', popup: 'tools' }, false],
    ['b', {}, { type: 'tool', tool: 'pencil' }, false],
    ['e', { shift: true }, { type: 'tool', tool: 'eraser' }, false],
    ['i', {}, { type: 'tool', tool: 'picker' }, false],
    ['g', {}, { type: 'tool', tool: 'fill' }, false],
    ['r', {}, { type: 'tool', tool: 'swap' }, false],
    ['m', {}, { type: 'tool', tool: 'select' }, false],
    ['', {}, { type: 'tool', tool: 'finish' }, false],
    ['z', { mod: true }, { type: 'undo' }, true],
    ['z', { mod: true, shift: true }, { type: 'redo' }, true],
    ['c', { mod: true }, { type: 'copy' }, false],
    ['x', { mod: true }, { type: 'cut' }, true],
    ['v', { mod: true }, { type: 'paste', inPlace: false }, true],
    ['v', { mod: true, shift: true }, { type: 'paste', inPlace: true }, true],
    ['v', { shift: true }, { type: 'flipArea', axis: 'y' }, false],
    ['h', { shift: true }, { type: 'flipArea', axis: 'x' }, false],
    ['f', { shift: true }, { type: 'fillArea' }, false],
    ['d', { shift: true }, { type: 'dither' }, true],
    ['arrowleft', {}, { type: 'moveArea', dx: -1, dy: 0 }, true],
    ['arrowright', {}, { type: 'moveArea', dx: 1, dy: 0 }, true],
    ['arrowup', {}, { type: 'moveArea', dx: 0, dy: -1 }, true],
    ['arrowdown', {}, { type: 'moveArea', dx: 0, dy: 1 }, true],
    ['escape', {}, { type: 'deselect' }, false]
  ])('%s with %o', (key, modifiers, action, preventDefault) => {
    expect(press(key, modifiers)).toEqual(preventDefault ? { action, preventDefault: true } : { action })
  })

  it('ignores Option combinations before running shortcuts or stopping playback', () => {
    expect(shortcutKey({ key: 'ㅋ', code: 'KeyZ', altKey: true })).toBeNull()
    expect(press('ㅋ', { code: 'KeyZ', mod: true, altKey: true })).toBeNull()
    expect(press('Ï', { code: 'KeyF', shift: true, altKey: true }, { hasSelection: true })).toBeNull()
    expect(press('d', { shift: true, altKey: true }, { playing: true })).toBeNull()
    expect(press(',', { altKey: true }, { multipleCuts: true })).toBeNull()
    expect(press('t', { altKey: true })).toBeNull()
  })

  it('opens the help with the physical question mark key', () => {
    const slash = { code: 'Slash', shift: true }
    const show = { action: { type: 'showShortcuts' }, preventDefault: true }
    expect(press('Process', slash)).toEqual(show)
    expect(press('Process', slash, { popup: 'palette' })).toEqual(show)
    expect(press('?', { ...slash, mod: true })).toBeNull()
    expect(press('/', { code: 'Slash' })).toBeNull()
  })

  it('gives the popup priority over playback and selection shortcuts', () => {
    const palette = { popup: 'palette', playing: true, hasSelection: true } as const
    const tools = { ...palette, popup: 'tools' } as const
    expect(press('delete', {}, palette)).toBeNull()
    expect(press('arrowleft', {}, tools)).toBeNull()
    expect(press('v', { mod: true }, palette)).toBeNull()
    expect(press('z', { mod: true }, tools)).toBeNull()
    expect(press('escape', { mod: true }, palette)?.action).toEqual({ type: 'closePopup' })
    expect(press('u', {}, palette)?.action).toEqual({ type: 'underlay' })
    expect(press('t', {}, palette)?.action).toEqual({ type: 'togglePopup', popup: 'tools' })
    expect(press('e', { shift: true }, tools)?.action).toEqual({ type: 'tool', tool: 'eraser' })
    expect(press('e', {}, palette)).toBeNull()
  })

  it('stops playback for edit keys even when the edit would be unavailable', () => {
    const playing = { playing: true }
    for (const key of ['delete', 'backspace', 'arrowdown']) {
      expect(press(key)).toEqual(key === 'arrowdown' ? { action: { type: 'moveArea', dx: 0, dy: 1 }, preventDefault: true } : null)
      expect(press(key, { mod: true })).toBeNull()
      expect(press(key, { mod: true }, playing)).toEqual({ action: { type: 'stopPlayback' }, preventDefault: true })
      expect(press(key, {}, playing)).toEqual({ action: { type: 'stopPlayback' }, preventDefault: true })
    }
    expect(press('z', { mod: true }, { playing: true, comparing: true })?.action).toEqual({ type: 'stopPlayback' })
  })

  it('leaves comparison arrows alone and warns on cell edits', () => {
    const comparing = { comparing: true }
    expect(press('arrowup', {}, comparing)).toBeNull()
    expect(press('delete', {}, comparing)).toEqual({ action: { type: 'compareWarning' } })
    expect(press('v', { shift: true }, comparing)).toEqual({ action: { type: 'compareWarning' } })
    expect(press('v', { mod: true }, comparing)).toEqual({ action: { type: 'compareWarning' } })
    expect(press('c', { mod: true }, comparing)?.action).toEqual({ type: 'copy' })
    expect(press('z', { mod: true }, comparing)?.action).toEqual({ type: 'undo' })
  })

  it('takes the selection and cuts into account without changing modifier rules', () => {
    expect(press('escape', {}, { draggingArea: true })?.action).toEqual({ type: 'cancelDrag' })
    expect(press('escape', { mod: true })).toBeNull()
    expect(press('delete', {}, { hasSelection: true })?.action).toEqual({ type: 'clearArea' })
    expect(press('backspace', { shift: true }, { hasSelection: true })?.action).toEqual({ type: 'clearOutsideArea' })
    expect(press('.', {}, { multipleCuts: true })?.action).toEqual({ type: 'stepCut', step: 1 })
    expect(press(',', {}, { multipleCuts: true })?.action).toEqual({ type: 'stepCut', step: -1 })
    expect(press('>', { code: 'Period', shift: true }, { multipleCuts: true })).toBeNull()
    expect(press('.')).toBeNull()
    expect(press('.', { mod: true }, { multipleCuts: true })).toBeNull()
    expect(press('p', { shift: true })).toBeNull()
    expect(press('m', { mod: true })).toBeNull()
  })
})
