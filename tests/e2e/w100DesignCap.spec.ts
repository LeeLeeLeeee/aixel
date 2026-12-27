import { expect, test, type Page } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { registerBuiltinMethods } from '../../src/core/methods'
import { createCharacter } from '../../src/core/stages'
import { createKindAsset } from '../../src/core/stages/kinds'
import { toStageScreen } from './stageScreen'
import { prepareFakeAi, prepareTaskFixture, writeTestSettings } from './taskFixture'
import { button, DESIGN_PICTURES, launchTaskApp, openPage, workDir } from './w74Tasks'

const cost = '추가 생성이 시작돼 비용이 들었을 수 있습니다.'
const over = {
  codexEvents: ['a', 'b'].map(id => ({ event: { type: 'item.started', item: { type: 'tool_call', tool: 'image_generation', id } } })),
  holdMs: 30000,
  savedOriginal: join(DESIGN_PICTURES, 'cand1.png')
}

async function withDesign(kind: 'paint' | 'pixel' | 'character', check: (page: Page, setPlan: (plan: object) => Promise<void>, dir: string) => Promise<void>) {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('시안 상한')
  try {
    const { root } = fixture.library
    const dir = workDir(fixture)
    await writeTestSettings(fixture.userData, { agyDraw: true })
    const ai = await prepareFakeAi(dir)
    await writeFile(join(dir, 'bin', 'agy'), `#!/bin/sh\nexec node "${resolve('tests/fixtures/fake-agy.mjs')}" "$@"\n`)
    if (kind === 'character') {
      await createCharacter(root, { name: '돌쥐', request: '위에서 보는 돌쥐', gameId: null, partRig: 'biped', mannequin: false })
    } else {
      await createKindAsset({ root, name: '방패', request: '청동 방패', gameId: null, method: kind,
        settings: { kind: 'item', item: { size: 32, held: false, madeFor: null } } })
    }
    const app = await launchTaskApp(fixture.userData, root, { ...ai.env,
      AIXEL_AGY_BRAIN: join(dir, 'brain'), AIXEL_FAKE_AGY_PLAN: ai.env.AIXEL_FAKE_PLAN_FILE })
    try {
      const page = await openPage(app, 1440, 960)
      await button(page, kind === 'character' ? '돌쥐' : '방패').click()
      if (kind === 'pixel') await toStageScreen(page)
      await check(page, ai.setPlan, dir)
    } finally { await app.close() }
  } finally { await fixture.dispose() }
}

async function submit(page: Page, tool: 'codex' | 'both', workspace = false) {
  if (workspace) await button(page, /^시안 (다시 )?요청 · AI$/).click()
  await page.getByLabel('실행할 AI').selectOption(tool)
  await page.getByLabel('시안 수').selectOption('1')
  await button(page, workspace ? '시안 요청 보내기' : '시안 요청').click()
}

test('2D 그림 상한 중단 뒤 불완전한 파일만 있으면 0장의 이유와 비용을 알린다', async () => {
  await withDesign('paint', async (page, setPlan, dir) => {
    const savedOriginal = join(dir, 'incomplete.png')
    await writeFile(savedOriginal, Buffer.alloc(12))
    await setPlan({ ...over, savedOriginal })
    await submit(page, 'codex')
    const reason = page.getByText(/^이유: Codex 실행에 그림 파일이 남았지만 등록할 시안이 없습니다/)
    await expect(reason).toContainText(cost)
    await expect(reason).toContainText('생성 완료 장수는 미확인입니다.')
    expect((await reason.innerText()).split(cost)).toHaveLength(2)
  })
})

test('단계 화면에서 두 AI의 시작 안내보다 상한 경고가 앞서고 해당 카드에도 남는다', async () => {
  await withDesign('pixel', async (page, setPlan) => {
    await setPlan({ ...over, pictures: [join(DESIGN_PICTURES, 'cand2.png')] })
    await submit(page, 'both')
    const runs = page.locator('.design-batch li')
    await expect(runs.filter({ hasText: 'agy' })).toContainText('시안 1장 받음')
    await expect(page.locator('.stage-message')).toContainText(cost)
    await expect(page.locator('.stage-message')).not.toContainText('agy에게도 시안을 요청했습니다')
    await expect(runs.filter({ hasText: 'Codex' })).toContainText(cost)
  })
})

test('시안 고르기에서 두 AI의 경고와 실패를 함께 알리고 다음 요청이 0장이면 기존 후보 옆에 상세가 남는다', async () => {
  await withDesign('character', async (page, setPlan) => {
    await setPlan({ ...over, fail: '가짜 agy 실패' })
    await submit(page, 'both', true)
    const candidate = page.locator('.dw-candidates button')
    await expect(candidate).toBeVisible()
    const note = page.locator('.ws-note')
    await expect(note).toContainText('agy · AI가')
    await expect(note).toContainText('Codex · 요청 1장 중 1장')
    await expect(note).toContainText(cost)
    const detail = page.locator('.dw-canvas .redraw-error')
    await detail.locator('summary').click()
    await expect(detail.locator('p').first()).toContainText(cost)
    await expect(detail.locator('p').first()).toContainText('agy · AI가 일을 끝내지 못하고 멈췄습니다.')
    await expect(detail.locator('p').last()).toContainText('가짜 agy 실패')
    await detail.locator('summary').click()
    const rejected = '위에서 보는 모습보다 정면에 가까워 후보를 저장하지 않았습니다.'
    await setPlan({ codexEvents: [
      { event: { type: 'item.completed', item: { type: 'agent_message', text: rejected } } },
      { event: { type: 'turn.completed' } }
    ] })
    await expect(page.locator('.ws-next')).toHaveText('시안 1로 확정')
    await submit(page, 'codex', true)
    await expect(note).toContainText('Codex의 그림 생성이 확인되지 않았습니다.')
    await detail.locator('summary').click()
    await expect(detail.getByText(rejected, { exact: true })).toBeVisible()
    await expect(candidate).toBeVisible()
  })
})

test('두 AI 모두 실패해도 먼저 시작한 Codex의 0장 비용 경고와 agy 실패를 함께 보여 준다', async () => {
  await withDesign('character', async (page, setPlan) => {
    await setPlan({ ...over, savedOriginal: null, fail: '가짜 agy 실패' })
    await submit(page, 'both', true)
    const detail = page.locator('.dw-empty .redraw-error')
    await detail.locator('summary').click()
    await expect(detail).toContainText('agy · AI가 일을 끝내지 못하고 멈췄습니다.')
    await expect(detail).toContainText('Codex의 그림 생성이 확인되지 않았습니다.')
    await expect(detail).toContainText(cost)
  })
})

test('필터에 막힌 뒤 초과 재시도를 멈추면 해당 AI의 필터 사유와 비용을 모두 표시한다', async () => {
  await withDesign('character', async (page, setPlan) => {
    const [first, retry] = over.codexEvents
    await setPlan({ ...over, savedOriginal: null, pictures: [join(DESIGN_PICTURES, 'cand2.png')],
      codexEvents: [first, { event: { type: 'error', message: 'moderation_blocked: image request rejected' } }, retry] })
    await submit(page, 'both', true)
    await expect(page.locator('.dw-candidates button')).toBeVisible()
    const note = page.locator('.ws-note')
    await expect(note).toContainText('Codex · 그림 생성 필터에 막힘')
    await expect(note).toContainText('Codex · 요청 1장')
    await expect(note).toContainText(cost)
    await expect(note).not.toContainText('moderation_blocked')
    const detail = page.locator('.dw-canvas .redraw-error')
    await detail.locator('summary').press('Enter')
    await expect(detail).toContainText('Codex · 그림 생성 필터에 막힘')
    await expect(detail).toContainText(cost)
  })
})

test('두 AI가 모두 상한 뒤 후보를 남겨도 키보드로 두 경고를 읽고 다음 일반 오류의 상세도 연다', async () => {
  await withDesign('character', async (page, setPlan, dir) => {
    await page.setViewportSize({ width: 1120, height: 760 })
    const release = join(dir, 'release-codex')
    const codexEvents = over.codexEvents.map(event => ({ ...event, waitForFile: release }))
    await setPlan({ ...over, codexEvents, pictures: [join(DESIGN_PICTURES, 'cand2.png')], extraStart: true })
    await submit(page, 'both', true)
    const candidates = page.locator('.dw-candidates button')
    await expect(candidates).toHaveCount(1)
    await expect(candidates).toBeDisabled()
    await expect(candidates).toHaveAttribute('aria-pressed', 'false')
    await expect(button(page, '시안 1로 확정')).toHaveCount(0)
    await writeFile(release, '')
    await expect(candidates).toHaveCount(2)
    await expect(page.locator('.ws-next')).toHaveText('시안 다시 요청 · AI')
    await expect(candidates.locator('.dw-picked')).toHaveCount(0)
    const detail = page.locator('.dw-canvas .redraw-error')
    const summary = detail.locator('summary')
    await summary.press('Enter', { timeout: 5000 })
    const warning = detail.locator('p').first()
    await expect(warning).toBeVisible()
    for (const tool of ['Codex', 'agy']) await expect(warning).toContainText(`${tool} · 요청 1장 중 1장 · 초과 생성 시도를 멈췄습니다. ${cost}`)
    await summary.press('Enter')
    await writeFile(join(dir, 'bin', 'codex'), '#!/bin/sh\necho "가짜 실행 종료 진단" >&2\nexit 3\n')
    await submit(page, 'codex', true)
    await expect(page.locator('.ws-note')).toContainText('끝 코드 3')
    await summary.press('Enter')
    await expect(detail.getByText('가짜 실행 종료 진단', { exact: true })).toBeVisible()
    await expect(candidates).toHaveCount(2)
  })
})
