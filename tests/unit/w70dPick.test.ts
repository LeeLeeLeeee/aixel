import { describe, expect, it } from 'vitest'
import { numberTriedIssues } from '../../src/core/stages/motionPick'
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
})

describe('W70d 26: 「이 캐릭터에 짓기」 뒤 알림 글', () => {
  const started = { name: '걷기', text: '「걷기」를 짓기 시작했습니다.', at: Date.parse('2026-12-13T10:00:00Z') }

  it('짓는 동안은 시작 글을 경고 색 없이 보인다', () => {
    expect(startedLine(started, [job({ running: true, steps: [{ stageId: 's', dir: null, label: '기준 방향', state: 'running', text: '' }] })]))
      .toEqual({ text: '「걷기」를 짓기 시작했습니다.', warn: false })
  })

  it('모든 방향을 다 지으면 「다 지었습니다」로 바꾸고 경고 색을 쓰지 않는다', () => {
    expect(startedLine(started, [job({})])).toEqual({ text: '「걷기」를 다 지었습니다. 아래 「걷기」에서 방향마다 열어 볼 수 있습니다.', warn: false })
  })

  it('멈추면 경고 색으로 멈춘 것을 말한다', () => {
    const stopped = job({ stop: { stageId: 's', text: '로그인이 필요합니다', at: '2026-12-13T10:00:05Z' }, steps: [{ stageId: 's', dir: null, label: '기준 방향', state: 'stopped', text: '' }] })
    expect(startedLine(started, [stopped])).toEqual({ text: '「걷기」 짓기가 멈췄습니다. 아래 「걷기」에서 까닭을 보고 「이어서 짓기」를 눌러 주세요.', warn: true })
  })

  it('「이어서 짓기」 앞의 멈춤이 아직 남아 있으면 시작 글을 그대로 보인다', () => {
    const old = job({ stop: { stageId: 's', text: '로그인이 필요합니다', at: '2026-12-13T09:00:00Z' }, steps: [{ stageId: 's', dir: null, label: '기준 방향', state: 'stopped', text: '' }] })
    expect(startedLine(started, [old])).toEqual({ text: '「걷기」를 짓기 시작했습니다.', warn: false })
  })

  it('남은 방향이 있으면 다 지었다고 하지 않는다', () => {
    expect(startedLine(started, [job({ later: ['ne'] })])?.text).toBe('「걷기」의 그린 방향을 지었습니다. 남은 방향은 아래 「걷기」에서 이어 짓습니다.')
  })

  it('시작한 짓기가 없으면 아무것도 보이지 않는다', () => {
    expect(startedLine(null, [job({})])).toBeNull()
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
