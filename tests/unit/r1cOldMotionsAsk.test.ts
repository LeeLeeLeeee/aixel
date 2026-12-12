import { createElement as h, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { wordJosa } from '../../src/shared/korean'
import { OldMotionsAsk } from '../../src/renderer/stage/OldMotionsAsk'

// R1c: 단계 화면과 동작 화면의 「옛 기준 동작과 함께 보내기」 물음은 한 부품이 그립니다. 글과 단추는 고치기 전 두 화면의 것과 같아야 합니다.
const names = ['걷기', '공격']
const noop = (): void => {}
/** React splits neighbouring text with comments in static markup; the page shows the same words either way. */
const shown = (element: ReactElement): string => renderToStaticMarkup(element).replaceAll('<!-- -->', '')

/** 고치기 전 단계 화면(StageScreen)의 물음, 글자 그대로. */
const stageBefore = (busy: boolean) => h('div', { className: 'todo-next-buttons', role: 'group', 'aria-label': '옛 기준 동작과 함께 보내기' },
  h('p', { className: 'hint hint-warn' }, names.join(', '), wordJosa(names.at(-1)!, '은', '는'), ' 옛 기준 그림입니다. 그대로 보내면 게임에서 동작마다 그림이 달라 보입니다.'),
  h('button', { type: 'button', className: 'btn', disabled: busy }, '그대로 보내기'),
  h('button', { type: 'button', className: 'btn' }, '동작 먼저 고치기'))

/** 고치기 전 동작 화면(MotionScreen)의 물음, 글자 그대로. */
const motionBefore = (canRun: boolean) => h('div', { className: 'motion-actions', role: 'group', 'aria-label': '옛 기준 동작과 함께 보내기' },
  h('p', { className: 'hint hint-warn' }, `${names.join(', ')}${wordJosa(names.at(-1) ?? '', '은', '는')} 옛 기준 그림입니다.`, ' 그대로 보내면 게임에서 동작마다 그림이 달라 보입니다.'),
  h('button', { type: 'button', className: 'btn', disabled: !canRun }, '그대로 보내기'),
  h('button', { type: 'button', className: 'btn' }, '동작 먼저 고치기'))

describe('R1c 옛 기준 그림 경고 한 곳에', () => {
  it('단계 화면과 동작 화면에 고치기 전과 같은 글, 묶음 이름, 단추를 그립니다', () => {
    for (const busy of [false, true]) {
      expect(shown(h(OldMotionsAsk, { names, className: 'todo-next-buttons', sendDisabled: busy, onSend: noop, onFix: noop }))).toBe(shown(stageBefore(busy)))
      expect(shown(h(OldMotionsAsk, { names, className: 'motion-actions', sendDisabled: !busy, onSend: noop, onFix: noop }))).toBe(shown(motionBefore(busy)))
    }
    expect(shown(h(OldMotionsAsk, { names: ['서기'], className: 'motion-actions', sendDisabled: false, onSend: noop, onFix: noop })))
      .toContain('서기는 옛 기준 그림입니다. 그대로 보내면 게임에서 동작마다 그림이 달라 보입니다.')
  })

  it('「그대로 보내기」와 「동작 먼저 고치기」는 화면이 준 일을 하고, 보내기만 막을 수 있습니다', () => {
    const onSend = vi.fn()
    const onFix = vi.fn()
    const tree = OldMotionsAsk({ names, className: 'motion-actions', sendDisabled: true, onSend, onFix })
    const [, send, fix] = (tree.props as { children: ReactElement<{ disabled?: boolean; onClick: () => void }>[] }).children
    expect(send.props.disabled).toBe(true)
    expect(fix.props.disabled).toBeUndefined()
    send.props.onClick()
    expect(onSend).toHaveBeenCalledTimes(1)
    expect(onFix).not.toHaveBeenCalled()
    fix.props.onClick()
    expect(onFix).toHaveBeenCalledTimes(1)
  })
})
