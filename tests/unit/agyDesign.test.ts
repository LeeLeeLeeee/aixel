import { mkdir, mkdtemp, readdir, readFile, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createLineReader } from '../../src/main/runner/activity'
import { collectAgyPictures } from '../../src/main/runner/agy'
import { TOOL_SPECS } from '../../src/main/runner/launch'
import { agyDrawSteps } from '../../src/core/stages/agyDraw'

const ID = '1365f7b3-da14-412c-943e-742c1e53ac34'
const SUB = '2365f7b3-da14-412c-943e-742c1e53ac34'
const line = (event: unknown): string => JSON.stringify(event)

describe('M12e agy 실행 읽기', () => {
  it('agy 1.5.25 stream-json: 대화 ID, 그림 그리는 중, 끝 보고', () => {
    const read = createLineReader('agy')
    expect(read(line({ event: 'init', conversation_id: ID, init: { model: 'gemini-4-neon-high' } }))).toEqual([{ activity: '시작했습니다 · gemini-4-neon-high', session: ID }])
    const step = read(line({ event: 'step_update', step_update: { conversation_id: ID, state: 'ACTIVE', step_type: 'subagent', subagent_info: { subagents: [{ type_name: 'image-generator', conversation_id: SUB }] } } }))
    expect(step).toEqual([{ session: ID }, { session: SUB }, { generationStart: SUB }, { activity: '그림 그리는 중' }])
    expect(read(line({ event: 'step_update', step_update: { conversation_id: ID, state: 'ERROR', step_type: 'tool', tool_name: 'run_command', tool_info: { error: { type: 'TOOL_ERROR', message: 'permission check failed' } } } })))
      .toEqual([{ session: ID }, { activity: '주의: permission check failed' }])
    expect(read(line({ event: 'result', result: { status: 'SUCCESS', response: '그렸습니다', denied_actions: [{ action: 'command', display_name: 'Bash' }] } })))
      .toEqual([{ denied: 'Bash' }, { activity: '끝: 그렸습니다', end: { ok: true, message: '그렸습니다' } }])
  })

  it('그림 하위 에이전트는 같은 단계의 반복 알림을 구별하고 완료 수로 추정하지 않는다', () => {
    const read = createLineReader('agy')
    const step = (step_index: number) => read(line({ event: 'step_update', step_update: {
      conversation_id: ID, step_index, state: 'ACTIVE', step_type: 'subagent',
      subagent_info: { subagents: [{ type_name: 'image-generator' }] }
    } }))
    const events = [...step(0), ...step(0), ...step(1)]
    expect(new Set(events.map(e => e.generationStart).filter(Boolean)).size).toBe(2)
    expect(events.some(e => e.generationId)).toBe(false)
  })

  it('같은 그림 하위 에이전트에 단계 번호가 뒤늦게 와도 한 번만 센다', () => {
    const read = createLineReader('agy')
    const step = (step_index?: number) => read(line({ event: 'step_update', step_update: {
      conversation_id: ID, step_index, state: 'ACTIVE', step_type: 'subagent',
      subagent_info: { subagents: [{ type_name: 'image-generator', conversation_id: SUB }] }
    } }))
    expect([...step(), ...step(3)].map(e => e.generationStart).filter(Boolean)).toEqual([SUB, SUB])
  })

  it('로그인 실패 결과는 그 오류 글로 끝난다', () => {
    const read = createLineReader('agy')
    expect(read(line({ event: 'result', result: { status: 'ERROR', response: '', error: 'authentication failed or timed out' } })))
      .toEqual([{ activity: '실패: authentication failed or timed out', end: { ok: false, message: 'authentication failed or timed out' } }])
  })

  it('agy 인자: 셸 없이 편집만, stream-json, 모델 기본값', () => {
    const args = TOOL_SPECS.agy.args({ prompt: '그려', cwd: '/run', mcpUrl: '', token: '', design: true, write: ['/run'], commands: [], choice: { tool: 'agy', account: null, model: null, effort: null } })
    expect(args).toEqual(expect.arrayContaining(['--output-format', 'stream-json', '--mode', 'accept-edits', '--model', 'gemini-4-neon-high']))
    expect(args[args.indexOf('-p') + 1]).toContain('그려')
    expect(agyDrawSteps(2, ['/run/reference-1.png'])).toContain('PNG 2장')
  })
})

describe('M12e agy 그림 가져오기', () => {
  it('이 실행의 대화 폴더에서 새 PNG만, 먼저 끝난 차례로 out/에 넣는다', async () => {
    const root = await mkdtemp(join(tmpdir(), 'aixel-agy-'))
    const brain = join(root, 'brain')
    const out = join(root, 'out')
    await mkdir(join(brain, ID), { recursive: true })
    await mkdir(join(brain, 'not-a-conversation'))
    await mkdir(out)
    const since = Date.now() - 1000
    const old = join(brain, ID, 'old.png')
    await writeFile(old, 'old')
    await utimes(old, new Date(since - 60_000), new Date(since - 60_000))
    await writeFile(join(brain, ID, 'second.png'), 'second')
    await utimes(join(brain, ID, 'second.png'), new Date(since + 600), new Date(since + 600))
    await writeFile(join(brain, ID, 'first.png'), 'first')
    await utimes(join(brain, ID, 'first.png'), new Date(since + 300), new Date(since + 300))
    await writeFile(join(brain, ID, 'notes.md'), 'x')
    await writeFile(join(brain, 'not-a-conversation', 'x.png'), 'x')
    expect(await collectAgyPictures(brain, [ID, 'not-a-conversation'], since, out, 3)).toBe(2)
    expect((await readdir(out)).sort()).toEqual(['candidate-1.png', 'candidate-2.png'])
    expect(await readFile(join(out, 'candidate-1.png'), 'utf8')).toBe('first')
    expect(await collectAgyPictures(brain, [ID], since, join(root, 'out'), 1)).toBe(1)
    // 07 방향, 동작 시트: every picture has a place, so two pictures for one place are refused rather than guessed.
    const empty = join(root, 'empty')
    await mkdir(empty)
    await expect(collectAgyPictures(brain, [ID], since, empty, 1, true)).rejects.toThrow(/2장.*원본은 실행 기록에 보존됨/)
    expect(await readdir(empty)).toEqual(['originals'])
    expect(await readFile(join(empty, 'originals', 'original-1.png'), 'utf8')).toBe('first')
    expect(await readFile(join(empty, 'originals', 'original-2.png'), 'utf8')).toBe('second')
    expect(await collectAgyPictures(brain, [ID], since, join(root, 'out'), 2, true)).toBe(2)
  }, 30_000)

  it('PNG 없이 JPG만 내면 까닭을 말하고 받지 않는다', async () => {
    const root = await mkdtemp(join(tmpdir(), 'aixel-agy-'))
    await mkdir(join(root, ID))
    await writeFile(join(root, ID, 'sheet.jpg'), 'jpg')
    await expect(collectAgyPictures(root, [ID], Date.now() - 5000, root, 3)).rejects.toThrow('투명 배경 PNG')
  }, 30_000)
})
