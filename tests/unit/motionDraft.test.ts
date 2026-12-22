import { describe, expect, it } from 'vitest'
import { claudeArgs, codexArgs, type LaunchSpec } from '../../src/main/runner/launch'
import { previewFit } from '../../src/shared/mannequinMotion'
import { draftAgainFor, draftKeys, motionDraftAskProblem, motionDraftPrompt, parseMotionDraft, type MotionDraftAsk } from '../../src/shared/motionDraft'
import { basisOf } from '../../src/shared/motionTemplates'
import { libraryCardLine } from '../../src/renderer/stage/pickCards'

const HUMAN = { template: 'humanoid', templateVersion: 1 }
const FOUR = { template: 'quadruped', templateVersion: 1 }
const ask: MotionDraftAsk = { name: '공격', request: '검을 머리 위로 들었다가 내려 벤다', cuts: 3, loop: false }
const answer = (body: unknown): string => JSON.stringify(body)
const swing = [
  { label: '준비', ms: 120, pose: { 'arm_r_up.raise': 20 } },
  { label: '들어 올림', ms: 150, pose: { 'arm_r_up.raise': 150, 'torso.twist': -10 } },
  { label: '내려 벰', ms: 90, pose: { 'arm_r_up.raise': 40, 'torso.twist': 15 } }
]

describe('W55b AI 초안 검사', () => {
  it('코드 울타리와 앞뒤 글을 걷어 내고, 소수 ms는 반올림, 빠진 ms는 거절한다', () => {
    const fenced = `초안입니다.\n\`\`\`json\n${answer({ cuts: swing.map((c, i) => i === 0 ? { ...c, ms: 119.6 } : c), hit: { cut: 3, chain: 'arm_r' } })}\n\`\`\`\n끝.`
    const { doc, notices } = parseMotionDraft(fenced, HUMAN, ask)
    expect(doc.cuts.map((c) => [c.id, c.label, c.ms])).toEqual([['c1', '준비', 120], ['c2', '들어 올림', 150], ['c3', '내려 벰', 90]])
    expect(doc).toMatchObject({ name: '공격', loop: false, travel: 0, hit: { cutId: 'c3', chain: 'arm_r' } })
    expect(notices).toEqual([])
    const noMs = answer({ cuts: swing.map((c, i) => i === 1 ? { label: c.label, pose: c.pose } : c) })
    expect(() => parseMotionDraft(noMs, HUMAN, ask)).toThrow('2번 컷의 시간(ms)')
  })

  it('컷 수가 다르거나 모형에 없는 부위를 쓰면 거절하고, 범위 밖 값은 맞추며 알린다', () => {
    expect(() => parseMotionDraft(answer({ cuts: swing.slice(0, 2) }), HUMAN, ask)).toThrow('3컷이어야')
    const foreign = swing.map((c, i) => i === 0 ? { ...c, pose: { ...c.pose, 'tail_1.raise': 10, 'arm_r_up.x': 0.1 } } : c)
    expect(() => parseMotionDraft(answer({ cuts: foreign }), HUMAN, ask)).toThrow(/모형에 없는 부위.*tail_1\.raise.*arm_r_up\.x/)
    const wide = swing.map((c, i) => i === 1 ? { ...c, pose: { 'arm_r_up.raise': 999 } } : c)
    const { doc, notices } = parseMotionDraft(answer({ cuts: wide }), HUMAN, ask)
    const max = draftKeys(HUMAN).find((k) => k.key === 'arm_r_up.raise')!.max
    expect(doc.keys.c2.pose['arm_r_up.raise']).toBe(max)
    expect(notices.join()).toContain('2번 컷')
    expect(() => parseMotionDraft(answer({ cuts: swing.map((c) => ({ ...c, pose: { 'arm_r_up.raise': '90' } })) }), HUMAN, ask)).toThrow('숫자가 아닙니다')
  })

  it('타격 컷이 범위 밖이거나 사슬이 몸 틀에 없으면 타격을 비우고 알린다', () => {
    for (const hit of [{ cut: 4, chain: 'arm_r' }, { cut: 0, chain: 'arm_r' }, { cut: 2, chain: 'tail' }]) {
      const { doc, notices } = parseMotionDraft(answer({ cuts: swing, hit }), HUMAN, ask)
      expect(doc.hit).toBeNull()
      expect(notices).toContain('타격 컷이나 사슬이 몸 틀과 맞지 않아 타격을 비웠습니다')
    }
  })

  it('거의 움직이지 않는 초안은 거절하고, 1컷은 서 있는 자세와 견주며, 조절값도 움직임으로 친다', () => {
    const still = swing.map((c, i) => ({ ...c, pose: { 'arm_r_up.raise': 30 + i * 3 } }))
    expect(() => parseMotionDraft(answer({ cuts: still }), HUMAN, ask)).toThrow('거의 움직이지 않습니다')
    const one = { ...ask, cuts: 1 }
    expect(() => parseMotionDraft(answer({ cuts: [{ label: '섬', ms: 200, pose: {} }] }), HUMAN, one)).toThrow('거의 움직이지 않습니다')
    expect(parseMotionDraft(answer({ cuts: [{ label: '듦', ms: 200, pose: { 'arm_r_up.raise': 60 } }] }), HUMAN, one).doc.cuts).toHaveLength(1)
    const control = draftKeys(HUMAN).find((k) => k.unit === '값')
    if (control) {
      const cuts = swing.map((c, i) => ({ ...c, pose: { [control.key]: i === 1 ? control.max : control.min } }))
      expect(parseMotionDraft(answer({ cuts }), HUMAN, ask).doc.cuts).toHaveLength(3)
    }
  })

  it('네발 몸 틀의 지시에는 네발 예시와 사슬만 들어가고, 다리 옮기기 키는 빠진다', () => {
    const fit = previewFit(FOUR, { azimuth: 90, elevation: 0 }, {})
    const prompt = motionDraftPrompt(fit, { ...ask, name: '덮치기', request: '웅크렸다가 앞으로 덮친다', reason: '너무 작게 움직임' }, null, basisOf(fit))
    expect(prompt).toContain('예시 「네발 공격 (물기)」')
    expect(prompt).not.toContain('arm_r')
    expect(prompt).toContain('fl_l, fl_r, hl_l, hl_r')
    expect(prompt).toContain('옆모습')
    expect(prompt).toContain('다시 요청한 까닭: 너무 작게 움직임')
    expect(draftKeys(FOUR).some((k) => k.unit === '키' && k.part !== 'root')).toBe(false)
    expect(draftKeys(FOUR).some((k) => k.key === 'root.y')).toBe(true)
  })

  it('사람 몸 틀은 든 팔과 그 물건을 알려 준다', () => {
    const fit = previewFit(HUMAN, { azimuth: 0, elevation: 0 }, {})
    const prompt = motionDraftPrompt(fit, ask, { arm: 'right', guessed: false, item: '검' }, basisOf(fit))
    expect(prompt).toContain('「검」을 들었습니다')
    expect(prompt).toContain('앞모습')
    expect(prompt).toContain('예시 「사람형 공격」')
  })

  it('이름, 설명, 컷 수가 비거나 넘치면 실행 전에 막는다', () => {
    expect(motionDraftAskProblem(ask)).toBeNull()
    expect(motionDraftAskProblem({ ...ask, name: ' ' })).toContain('이름')
    expect(motionDraftAskProblem({ ...ask, request: '' })).toContain('설명')
    expect(motionDraftAskProblem({ ...ask, cuts: 25 })).toContain('컷 수')
  })

  it('짓기에서 PNG 이름으로 못 쓰는 이름은 초안을 받기 전에 막는다', () => {
    for (const name of ['.예행 동작', '가/나', '기준그림', 'a..b']) expect(motionDraftAskProblem({ ...ask, name })).toContain('PNG 파일 이름')
  })

  it('같은 이름으로 다시 받으면, 사이에 실패한 실행이 있어도 그 이름으로 마지막에 저장한 초안의 다음 판이 된다', () => {
    const at = '2026-12-11T00:00:00.000Z'
    const drafts = [
      { runId: 'r1', libraryId: 'ai-draft-1', version: 2, name: '막기', at },
      { runId: 'r2', libraryId: 'ai-draft-3', version: 1, name: '구르기', at }
    ]
    expect(draftAgainFor(drafts, ' 막기 ')).toBe('ai-draft-1')
    expect(draftAgainFor(drafts, '찌르기')).toBeUndefined()
  })

  it('라이브러리 카드는 AI 초안이라고 적는다', () => {
    expect(libraryCardLine({ version: 2, fromTemplate: false, aiDraft: true, madeFor: '기사' })).toBe('AI 초안 · 내 동작 2판 · 기사에서 만듦')
  })
})

describe('W55b 글로만 답하는 실행', () => {
  const spec: LaunchSpec = {
    prompt: '자세 초안', cwd: '/run/work', mcpUrl: '', token: '', design: false, write: [], commands: [], standalone: true, textOnly: true,
    choice: { tool: 'codex', model: null, effort: null, account: null }
  }

  it('Claude는 도구와 MCP 없이 글로만 답한다', () => {
    const args = claudeArgs({ ...spec, choice: { ...spec.choice, tool: 'claude' } })
    expect(args.slice(args.indexOf('--tools'), args.indexOf('--tools') + 2)).toEqual(['--tools', ''])
    expect(args).not.toContain('--allowedTools')
    expect(args).not.toContain('mcp__aixel')
    expect(args[args.indexOf('--append-system-prompt') + 1]).toContain('도구와 셸을 쓰지 않습니다')
  })

  it('Codex는 읽기 전용에 셸, 그림 생성, 웹 검색을 끄고 사용자 설정을 읽지 않는다', () => {
    const args = codexArgs(spec)
    expect(args).toContain('--ignore-user-config')
    expect(args).toContain('read-only')
    expect(args.join(' ')).toContain('--disable shell_tool --disable image_generation')
    expect(args.at(-1)).toContain('도구와 셸을 쓰지 않습니다')
    expect(args.at(-1)).not.toContain('image_gen')
  })

  it('Codex가 사용자 설정을 읽지 않을 때는 모델을 직접 넘긴다', () => {
    const model = (args: string[]) => args[args.indexOf('-m') + 1]
    expect(model(codexArgs(spec))).toBe('gpt-6.2-sol')
    expect(model(codexArgs({ ...spec, choice: { ...spec.choice, model: 'gpt-6-sol' } }))).toBe('gpt-6-sol')
    expect(codexArgs({ ...spec, standalone: false, textOnly: false })).not.toContain('-m')
  })
})
