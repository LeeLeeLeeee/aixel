import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { registerBuiltinMethods } from '../../src/core/methods'
import { numberTried, numberTriedIssues, tryCut } from '../../src/core/stages/motionPick'
import { basisOf, defaultValues, templateById, templateMotion } from '../../src/shared/motionTemplates'
import { libraryBaseline } from '../fixtures/libraryBaseline'
import { quarterBiped } from '../fixtures/quarterBiped'
import { pickStepWords, startedLine, tryingLine } from '../../src/renderer/stage/pickCards'
import type { PickInfo } from '../../src/shared/motions'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

type Job = PickInfo['jobs'][number]
const job = (over: Partial<Job>): Job => ({
  name: '걷기', motion: { id: 'm', version: 1, template: 'humanoid-walk', values: null }, stages: [], later: [], startedAt: '', stop: null,
  steps: [{ stageId: 's', dir: null, label: '기준 방향', state: 'built', text: '지음' }], running: false, ...over
}) as Job

describe('W70d 25: 「이 컷만 지어 보기」 검사 글은 지어 본 컷 번호로 말한다', () => {
  it('컷 하나만 지은 문서의 「1번」, 「컷 1」을 고른 컷 번호로 바꾼다', () => {
    const issues = [
      { rule: 'height', text: '1번: 키가 계획보다 2칸 작음 (맨 위 18행, 계획 16행). 부위 길이를 자세 그림대로 맞춥니다' },
      { rule: 'outline', text: '컷 1 · 무기 · 칸 (32, 44) — 외곽선' },
      { rule: 'joints', text: '1번: 머리가 몸통과 2칸 어긋남 (가로 +0, 세로 +2)' }
    ]
    expect(numberTriedIssues(issues, 3).map(({ text }) => text)).toEqual([
      '3번: 키가 계획보다 2칸 작음 (맨 위 18행, 계획 16행). 부위 길이를 자세 그림대로 맞춥니다',
      '컷 3 · 무기 · 칸 (32, 44) — 외곽선',
      '3번: 머리가 몸통과 2칸 어긋남 (가로 +0, 세로 +2)'
    ])
  })

  it('글 안의 다른 숫자(칸, 행)는 건드리지 않는다', () => {
    expect(numberTriedIssues([{ text: '1번: 1번 칸 11행' }], 12)[0].text).toBe('12번: 1번 칸 11행')
  })

  it('계획 검사에서 막힌 글도 고른 컷 번호로 말한다(리뷰 2)', () => {
    expect(numberTried('1번: 가장 낮은 칸이 40행 (바닥 50행). 떠 있으면 air: true', 2)).toBe('2번: 가장 낮은 칸이 40행 (바닥 50행). 떠 있으면 air: true')
  })
})

// 리뷰 4: the quarter biped's walk gives checks on every cut (W70d probe): cut 4 has one 「4번:」 cleanup row and six
// 「컷 4 ·」 outline rows. They must keep their cells and say cut 4, not the one-cut build's 1.
const pythonPath = process.env.AIXEL_TEST_PYTHON
describe.skipIf(!pythonPath)('W70d 25 리뷰 4: 실제로 지어 본 컷의 검사 글', () => {
  const copyCharacter = libraryBaseline(async (lib) => {
    registerBuiltinMethods()
    const { assetId, fit } = await quarterBiped(lib, pythonPath!)
    return { assetId, fit }
  })

  it('컷 4를 지어 보면 검사 글이 모두 「4번:」이나 「컷 4 ·」이고 칸 좌표는 그대로다', async () => {
    registerBuiltinMethods()
    const { lib, ids: { assetId, fit } } = await copyCharacter()
    const template = templateById('humanoid-walk')!
    const doc = templateMotion(template, defaultValues(template), basisOf(fit))
    const answer = await tryCut({ root: lib.root, assetId }, { doc, cut: 3, dir: null }, { resourceRoot: resolve(__dirname, '../..'), pythonPath })
    const texts = (answer.issues ?? []).map(({ text }) => text)
    expect(texts).toHaveLength(7)
    for (const text of texts) expect(text).toMatch(/^(4번:|컷 4 ·)/)
    expect(texts.filter((text) => text.startsWith('4번:'))).toEqual([expect.stringContaining('칸(x,y): (21,34), (43,40)')])
    expect(texts).toContain('컷 4 · 오른 손 · 칸 (23, 43) — 바깥 선이 열렸습니다. 이 칸을 외곽선 색으로 이어 주세요.')
  }, 600_000)
})

describe('W70d 26: 「이 캐릭터에 짓기」 뒤 알림 글', () => {
  const started = { name: '걷기', text: '「걷기」를 짓기 시작했습니다.', at: Date.parse('2026-12-13T10:00:00Z') }

  it('짓는 동안은 시작 글을 경고 색 없이 보인다', () => {
    expect(startedLine(started, [job({ running: true, steps: [{ stageId: 's', dir: null, label: '기준 방향', state: 'running', text: '' }] })], () => false))
      .toEqual({ text: '「걷기」를 짓기 시작했습니다.', warn: false })
  })

  it('모든 방향을 만들면 완료를 알리고 경고 색을 쓰지 않는다', () => {
    expect(startedLine(started, [job({})], () => false)).toEqual({ text: '「걷기」 · 만들기 완료', warn: false })
  })

  it('이어서 만들 수 있는 멈춤은 멈춘 방향을 보여 준다', () => {
    const stopped = job({ stop: { stageId: 's', text: '로그인이 필요합니다', at: '2026-12-13T10:00:05Z' }, steps: [{ stageId: 's', dir: null, label: '기준 방향', state: 'stopped', text: '', retry: true }] })
    expect(startedLine(started, [stopped], () => true)).toEqual({ text: '「걷기」 · 만들기 멈춤 · 기준 방향', warn: true })
  })

  it('자세 검토가 거절하면 방향과 까닭을 보여 준다', () => {
    const refused = job({ steps: [{ stageId: 's', dir: null, label: '기준 방향', state: 'stopped', text: '거절', refused: true }] })
    expect(startedLine(started, [refused], () => false)).toEqual({
      text: '「걷기」 · 만들기 멈춤 · 기준 방향 · 자세 검토 거절 · 아래 방향 열기 → 그래도 만들기', warn: true
    })
  })

  it('이어서 만들 수 없는 멈춤도 해당 방향을 보여 준다', () => {
    const blocked = job({ steps: [{ stageId: 's', dir: null, label: '기준 방향', state: 'stopped', text: '계획 검사에서 막힘' }] })
    expect(startedLine(started, [blocked], () => false)).toEqual({
      text: '「걷기」 · 만들기 멈춤 · 기준 방향', warn: true
    })
  })

  it('「이어서 짓기」 앞의 멈춤이 아직 남아 있으면 시작 글을 그대로 보인다', () => {
    const old = job({ stop: { stageId: 's', text: '로그인이 필요합니다', at: '2026-12-13T09:00:00Z' }, steps: [{ stageId: 's', dir: null, label: '기준 방향', state: 'stopped', text: '', retry: true }] })
    expect(startedLine(started, [old], () => true)).toEqual({ text: '「걷기」를 짓기 시작했습니다.', warn: false })
  })

  it('남은 방향이 있으면 다 지었다고 하지 않는다', () => {
    expect(startedLine(started, [job({ later: ['ne'] })], () => false)?.text).toBe('「걷기」 · 그린 방향 완료 · 남은 방향 있음')
  })

  it('시작한 짓기가 없으면 아무것도 보이지 않는다', () => {
    expect(startedLine(null, [job({})], () => false)).toBeNull()
  })
})

it('방향별 상태에서 저장된 상태 글을 만들기 표현으로 표시한다', () => {
  const step = job({}).steps![0]
  expect(pickStepWords(step)).toBe('만들기 완료')
  expect(pickStepWords({ ...step, state: 'waiting', text: '짓기 전' })).toBe('만들기 전')
  expect(pickStepWords({ ...step, state: 'running', text: '자세 그림 짓는 중' })).toBe('자세 그림 만드는 중')
  expect(pickStepWords({ ...step, state: 'stopped', text: '자세 그림만 지음', drawn: { done: 0, total: 6 } })).toBe('자세 그림만 만듦')
})

describe('W70d 34: 컷 하나 짓는 동안 지난 시간', () => {
  it('처음에는 지난 초와 대강 걸리는 시간을 말한다', () => {
    expect(tryingLine(12_400, null)).toBe('컷 만드는 중 · 12초 · 30초쯤 걸릴 수 있음')
  })

  it('한 번 지어 본 뒤에는 지난번 걸린 시간을 말한다', () => {
    expect(tryingLine(5_000, 33_200)).toBe('컷 만드는 중 · 5초 · 지난번 33초')
  })
})
