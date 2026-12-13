import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { registerBuiltinMethods } from '../../src/core/methods'
import { numberTried, numberTriedIssues, tryCut } from '../../src/core/stages/motionPick'
import { basisOf, defaultValues, templateById, templateMotion } from '../../src/shared/motionTemplates'
import { libraryBaseline } from '../fixtures/libraryBaseline'
import { quarterBiped } from '../fixtures/quarterBiped'
import { startedLine, tryingLine } from '../../src/renderer/stage/pickCards'
import type { PickInfo } from '../../src/shared/motions'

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

  it('모든 방향을 다 지으면 「다 지었습니다」로 바꾸고 경고 색을 쓰지 않는다', () => {
    expect(startedLine(started, [job({})], () => false)).toEqual({ text: '「걷기」를 다 지었습니다. 아래 「걷기」에서 방향마다 열어 볼 수 있습니다.', warn: false })
  })

  it('「이어서 짓기」로 다시 돌릴 수 있게 멈추면 그 단추를 누르라고 한다', () => {
    const stopped = job({ stop: { stageId: 's', text: '로그인이 필요합니다', at: '2026-12-13T10:00:05Z' }, steps: [{ stageId: 's', dir: null, label: '기준 방향', state: 'stopped', text: '', retry: true }] })
    expect(startedLine(started, [stopped], () => true)).toEqual({ text: '「걷기」 짓기가 멈췄습니다. 아래 「걷기」에서 까닭을 보고 「이어서 짓기」를 눌러 주세요.', warn: true })
  })

  it('자세 검토가 거절해 멈추면 「이어서 짓기」가 아니라 그 방향을 열어 고를 일을 말한다(리뷰 3)', () => {
    const refused = job({ steps: [{ stageId: 's', dir: null, label: '기준 방향', state: 'stopped', text: '거절', refused: true }] })
    expect(startedLine(started, [refused], () => false)).toEqual({
      text: '「걷기」 짓기가 기준 방향에서 멈췄습니다. 자세 검토가 거절했습니다. 아래 「기준 방향 · 멈춤」을 눌러 까닭을 보고 「그래도 짓기」나 계획을 고쳐 다시 검토받기를 골라 주세요.', warn: true
    })
  })

  it('다시 돌릴 수 없는 다른 멈춤은 그 방향을 열어 고치라고 한다', () => {
    const blocked = job({ steps: [{ stageId: 's', dir: null, label: '기준 방향', state: 'stopped', text: '계획 검사에서 막힘' }] })
    expect(startedLine(started, [blocked], () => false)).toEqual({
      text: '「걷기」 짓기가 기준 방향에서 멈췄습니다. 아래 「기준 방향 · 멈춤」을 눌러 까닭을 보고 그 방향을 고쳐 주세요.', warn: true
    })
  })

  it('「이어서 짓기」 앞의 멈춤이 아직 남아 있으면 시작 글을 그대로 보인다', () => {
    const old = job({ stop: { stageId: 's', text: '로그인이 필요합니다', at: '2026-12-13T09:00:00Z' }, steps: [{ stageId: 's', dir: null, label: '기준 방향', state: 'stopped', text: '', retry: true }] })
    expect(startedLine(started, [old], () => true)).toEqual({ text: '「걷기」를 짓기 시작했습니다.', warn: false })
  })

  it('남은 방향이 있으면 다 지었다고 하지 않는다', () => {
    expect(startedLine(started, [job({ later: ['ne'] })], () => false)?.text).toBe('「걷기」의 그린 방향을 지었습니다. 남은 방향은 아래 「걷기」에서 이어 짓습니다.')
  })

  it('시작한 짓기가 없으면 아무것도 보이지 않는다', () => {
    expect(startedLine(null, [job({})], () => false)).toBeNull()
  })
})

describe('W70d 34: 컷 하나 짓는 동안 지난 시간', () => {
  it('처음에는 지난 초와 대강 걸리는 시간을 말한다', () => {
    expect(tryingLine(12_400, null)).toBe('컷 하나를 짓는 중입니다… 12초 지남 · 컷 하나에 30초쯤 걸릴 수 있습니다.')
  })

  it('한 번 지어 본 뒤에는 지난번 걸린 시간을 말한다', () => {
    expect(tryingLine(5_000, 33_200)).toBe('컷 하나를 짓는 중입니다… 5초 지남 · 지난번에는 33초 걸렸습니다.')
  })
})
