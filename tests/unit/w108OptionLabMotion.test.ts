import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { labPoses } from '../../src/main/optionLab'
import { firstMotion, labMotions, motionDoc, motionEffectWords, motionOptions, type LabMotionSettings } from '../../src/renderer/lab/labMotion'
import { basisOf, defaultValues, MOTION_TEMPLATES, templateMotion } from '../../src/shared/motionTemplates'
import { previewFit } from '../../src/shared/mannequinMotion'

const [walk] = MOTION_TEMPLATES
const first = firstMotion(walk)
const open = (change: LabMotionSettings, now: LabMotionSettings = {}) => {
  const view = labMotions(walk, { now: { ...first, ...now }, compare: { ...first, ...now, ...change } })
  return { view, text: (key: string): string => motionEffectWords(view.effects.find((effect) => effect.key === key)!).text }
}

describe('옵션 확인의 동작 탭', () => {
  it.each(MOTION_TEMPLATES)('$label: 처음 값은 앱의 기본 동작과 같고 모든 값을 바꿀 수 있다', (template) => {
    const basis = basisOf(previewFit({ template: template.plan, templateVersion: 1 }, { azimuth: 270, elevation: 0 }))
    const start = firstMotion(template)
    expect(motionDoc(template, start)).toEqual(templateMotion(template, defaultValues(template, false), basis, true))
    for (const { key, values } of motionOptions(template)) {
      if (key !== 'request') expect(values.map(({ value }) => value)).toContain(start[key])
      for (const { value } of values) expect(labMotions(template, { now: start, compare: { ...start, [key]: value } }).compare.cuts.length).toBeGreaterThan(0)
    }
  })

  it('옵션마다 바뀐 것을 계산해 알린다', () => {
    expect(open({ stride: 1 }).text('stride')).toMatch(/^모형 \d+칸 바뀜 · 이동 거리 바뀜/)
    expect(open({ speed: 920 }).text('speed')).toMatch(/^한 주기 바뀜/)
    expect(open({ cuts: 8 }).text('cuts')).toContain('컷 수가 달라')
    expect(open({ amount: 1 }).text('amount')).toMatch(/^모형 \d+칸 바뀜/)
    expect(open({ ease: 'linear' }).view.compare.doc.keys).toHaveProperty('c4')
    expect(open({ ease: 'linear' }).view.compare.doc.keys).not.toHaveProperty('c2')
    expect(open({ ease: 'linear' }, { ease: 'step' }).text('ease')).toMatch(/^모형 \d+칸 바뀜/)
    const same = open({ request: '절뚝이며' })
    expect(same.view.cells).toBe(0)
    expect(same.text('request')).toContain('자세 요청 글 바뀜')
  })

  it('자세 요청은 앱이 자세 잡기에 보내는 글이다', async () => {
    const { now, compare } = await labPoses('codex', { now: '걷기', compare: '절뚝이며' }, { resourceRoot: process.cwd() })
    const rules = await readFile('resources/stages/motion-pose.md', 'utf8')
    expect(now.prompt).toBe(`${rules}\n요청 · 걷기`)
    expect(compare.prompt).toBe(`${rules}\n요청 · 절뚝이며`)
  })
})
