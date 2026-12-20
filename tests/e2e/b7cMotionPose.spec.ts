import { expect, test } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { readMotion, latestReference } from '../../src/core/stages/motions'
import { openLibraryDoc, readLibraryVersion } from '../../src/core/mannequinLibrary'
import { openAsset } from '../../src/core/asset'
import { readCharacterSpec, writeCharacterSpec } from '../../src/core/stages/character'
import { tallCopy } from './w81AssetFixture'

for (const camera of ['side', 'top-down', 'quarter'] as const) {
  test(`B7c · ${camera} · AI 없이 걷기 사본 열기`, async () => {
    const { fixture, assetId, open } = await tallCopy(`B7c ${camera}`)
    try {
      const asset = await openAsset(fixture.library, assetId)
      const spec = await readCharacterSpec(asset)
      await writeCharacterSpec(asset, { ...spec, defaults: { ...spec.defaults, camera, view: camera === 'side' ? 'side' : 'top' } })
      await open(async page => {
        await page.getByRole('button', { name: '톨', exact: true }).first().click()
        const next = page.locator('.ws-next')
        await expect(next).toContainText('자세 만들기')
        await next.click()
        const screen = page.locator('.motion-pose')
        await expect(screen).toContainText('걷기 / 자세')
        const chips = screen.locator('nav > button').filter({ hasText: /^[a-z]+ ·/ })
        const dirs = camera === 'side' ? ['e', 'w'] : camera === 'top-down' ? ['s', 'e', 'n', 'w'] : ['se', 'ne', 'sw', 'nw']
        await expect(chips).toHaveCount(dirs.length)
        expect((await chips.allTextContents()).map(t => t.split(' ')[0])).toEqual(dirs)
        await expect(chips.last()).toContainText('뒤집기')
        await expect(screen.locator('.mp-dot').first()).toBeVisible()
        await expect(screen.locator('.mp-images img').first()).toBeVisible({ timeout: 30000 })
        await screen.getByText('▶ 원래 속도').click()
        await expect(screen.locator('.primary')).toBeEnabled()
        expect((await openAsset(fixture.library, assetId)).meta.motions).toEqual({})
        await expect(screen.getByText('■ 멈춤')).toBeVisible()
        if (camera !== 'side') return
        await screen.locator('.primary').click()
        await expect(screen.getByRole('status')).toContainText('키 확정', { timeout: 30000 })
        const current = await openAsset(fixture.library, assetId)
        expect(current.meta.motions['걷기']).toBeTruthy()
        const stage = new StageStore<PixelDocument>(current, 'motion-' + current.meta.motions['걷기'])
        const before = await readMotion(stage)
        const model = before.model!
        const cut = screen.locator('.mp-cuts article').nth(1)
        await cut.locator('button').first().click()
        await screen.getByText('디딤발 ▾').click()
        await screen.locator('fieldset details[open] button[aria-pressed=true]').first().click()
        await expect(cut).toContainText('잠금')
        await screen.getByText('▶ 원래 속도').click()
        await screen.locator('.primary').click()
        await expect(screen.getByRole('status')).toContainText('키 확정', { timeout: 30000 })
        const after = await readMotion(stage)
        expect(after.model!.version).toBe(model.version)
        expect(after.plan.rig!.poses[1]).not.toEqual(before.plan.rig!.poses[1])
        const original = await readLibraryVersion(fixture.library, 'motion', model.motionId, model.version)
        if (original.kind !== 'motion') throw new Error('동작 판이 없습니다.')
        expect(original.cuts[1]).not.toHaveProperty('support')
        const setup = (await latestReference(current, 'rig'))!.document
        const frames = original.cuts.map(c => ({ id: c.id, durationMs: c.ms }))
        const mark = blankImage(1, 1)
        setPixel(mark, 0, 0, setup.palette[0])
        const image = await current.blobs.put(encodePng(mark), 'png')
        const cels = Object.fromEntries(frames.map((f, i) => [f.id, { x: i, y: i, z: 0, image }]))
        const tags = [{ name: '걷기', from: frames[0].id, to: frames.at(-1)!.id, direction: 'forward' as const, repeat: 0 }]
        await stage.createDraft({ ...setup, frames, tags, layers: [{ kind: 'pixel', id: 'paint', name: '손질', visible: true, cels }] }, 'human')
        const polish = join(stage.dir, 'polish.json')
        await writeFile(polish, '{"preserve":true}')
        const layers = (await stage.readDraft()).document.layers
        const time = await cut.locator('.mp-time').boundingBox()
        await page.mouse.move(time!.x + 5, time!.y + 5)
        await page.mouse.down()
        await page.mouse.move(time!.x + 15, time!.y + 5)
        await page.mouse.up()
        await expect(cut).toContainText(`${frames[1].durationMs + 10}ms`)
        await screen.getByText('▶ 원래 속도').click()
        await screen.locator('.primary').click()
        await expect(screen.getByRole('status')).toContainText('키 확정', { timeout: 30000 })
        expect((await readMotion(stage)).model!.version).toBe(model.version + 1)
        const saved = (await stage.readDraft()).document
        expect(saved.frames[1].durationMs).toBe(frames[1].durationMs + 10)
        expect(saved.layers).toEqual(layers)
        await screen.getByText('더 보기').click()
        await page.locator('[aria-controls=pm-more]').click()
        const strip = page.locator('.pm-cut')
        await strip.first().click()
        const add = page.getByRole('button', { name: '뒤에 더하기', exact: true })
        await add.click()
        await expect(strip).toHaveCount(frames.length + 1)
        await add.click()
        await expect(strip).toHaveCount(frames.length + 2)
        await strip.last().click()
        await page.locator('.pm-chain').getByRole('button', { name: '지우기', exact: true }).click()
        await expect(strip).toHaveCount(frames.length + 1)
        await page.locator('.ed-crumb-link', { hasText: '자세' }).click()
        await expect(screen.getByRole('status')).toContainText('손질한 그림과 맞지 않습니다')
        await expect(screen.locator('.primary')).toBeDisabled()
        await screen.getByText('등록한 컷 구성으로 되돌리기').click()
        await expect(screen.locator('.mp-cuts article')).toHaveCount(frames.length)
        await expect(cut).toContainText(`${frames[1].durationMs + 10}ms`)
        expect((await stage.readDraft()).document).toEqual(saved)
        await screen.getByText('되돌리기', { exact: true }).click()
        await expect(screen.locator('.mp-cuts article')).toHaveCount(frames.length + 1)
        await screen.getByText('▶ 원래 속도').click()
        await screen.getByText('새 구성으로 바뀐 컷만 다시 다듬기').click()
        await expect(screen).toHaveCount(0, { timeout: 30000 })
        const revised = (await stage.readDraft()).document
        expect(revised.frames).toHaveLength(frames.length + 1)
        expect(revised.frames.map(f => f.id)).toEqual((await readMotion(stage)).model!.cutIds)
        expect(revised.frames.slice(3)).toEqual(saved.frames.slice(1, -1))
        const kept = { ...cels }
        delete kept[frames.at(-1)!.id]
        expect(revised.layers).toEqual([{ ...layers[0], cels: kept }])
        expect(await readFile(polish, 'utf8')).toBe('{"preserve":true}')
      })
    } finally {
      await fixture.dispose()
    }
  })
}

test('B7c · 가짜 자세 잡기의 실패는 버리고 성공은 한 번에 되돌린다', async () => {
  const { fixture, assetId, open } = await tallCopy('B7c AI')
  try {
    await open(async page => {
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      await page.locator('.ws-next').click()
      const screen = page.locator('.motion-pose')
      await expect(screen).toContainText('걷기 / 자세')
      const asset = await openAsset(fixture.library, assetId)
      const { copies } = JSON.parse(await readFile(join(asset.dir, 'motion-look.json'), 'utf8'))
      const current = () => openLibraryDoc(fixture.library, 'motion', copies[0].id)
      const { hash, document } = await current()
      if (document.kind !== 'motion') throw new Error('동작 사본이 없습니다.')
      const cut = document.cuts[0].id
      const before = document.keys[cut].pose['torso.bend'] ?? 0
      const plan = { modelPose: { cut, values: { 'torso.bend': { before, after: before + 1 } }, reason: '상체 기울이기' } }
      const cli = join(fixture.library.root, '..', 'bin', 'codex')
      const script = `#!/bin/sh\nFAKE_PLAN='${JSON.stringify(plan)}' node "${resolve('tests/fixtures/fake-cli.mjs')}" "$@"\n`
      await writeFile(cli, script + 'exit 1\n')
      await screen.getByText('자세 잡기 · AI').click()
      await expect(screen.getByRole('status')).toContainText('자세 잡기 안 됨', { timeout: 40000 })
      expect((await current()).hash).toBe(hash)
      await writeFile(cli, script)
      await screen.getByText('다시 잡기 · AI').click()
      await expect(screen.getByRole('status')).toContainText('자세 잡기 끝', { timeout: 40000 })
      expect((await current()).hash).not.toBe(hash)
      await screen.getByText('AI 편집 되돌리기').click()
      await expect.poll(async () => (await current()).hash).toBe(hash)
    })
  } finally {
    await fixture.dispose()
  }
})

test('B7c · 시트에서 자세로 돌아가 더 보기로 사본을 열고 자세로 복귀한다', async () => {
  const { fixture, assetId, open } = await tallCopy('B7c 더 보기')
  try {
    await open(async page => {
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      const next = page.locator('.ws-next')
      const mode = async (name: string) => {
        await page.locator('.ws-crumb-menu').first().click()
        await page.getByRole('menuitem', { name, exact: true }).click()
      }
      await expect(next).toHaveText('자세 만들기')
      await mode('시트 그림으로 만들기')
      await expect(next).toHaveText('계획 요청 · AI')
      await expect(page.getByRole('button', { name: '이 컷만 시험' })).toBeVisible()
      await mode('자세로 만들기')
      await expect(next).toHaveText('자세 만들기')
      await page.getByTitle('동작 편집기에서 열기', { exact: true }).click()
      await expect(page.getByRole('button', { name: '판 확정', exact: true })).toBeDisabled()
      await page.locator('.ed-crumb-link', { hasText: '자세' }).click()
      await expect(page.locator('.motion-pose')).toContainText('걷기 / 자세')
      const screen = page.locator('.motion-pose')
      const second = screen.locator('nav button').nth(1)
      await second.click()
      const screenDir = (await second.innerText()).split(' ')[0]
      const cut = screen.locator('.mp-cuts article').nth(2)
      await cut.locator('button').first().click()
      await screen.getByText('더 보기').click()
      await expect(page.locator('.pm-cut[aria-pressed=true]')).toHaveAttribute('aria-label', '컷 3')
      await page.locator('[aria-controls=pm-more]').click()
      await expect(page.getByLabel('방향', { exact: true })).toHaveValue(screenDir)
      const label = page.getByLabel('컷 이름', { exact: true })
      await label.fill('새 자세')
      await label.press('Enter')
      await expect(page.locator('.pm-cut[aria-pressed=true]')).toContainText('새 자세')
      await page.locator('.ed-crumb-link', { hasText: '자세' }).click()
      await expect(cut).toContainText('잠금')
      await cut.getByText(/키로|사이로/).click()
      await expect(cut).toContainText('잠금 풀기')
      await page.evaluate(() => { window.confirm = () => true })
      await screen.getByText('사본 버리기').click()
      await expect(next).toHaveText('자세 만들기')
      expect((await openAsset(fixture.library, assetId)).meta.motions).toEqual({})
    })
  } finally {
    await fixture.dispose()
  }
})

test('B7c · 계획 동작의 이름, 컷, 시간, 디딤발을 가져오고 원래 시트를 보존한다', async () => {
  const { fixture, assetId, open } = await tallCopy('B7c 계획 이전')
  try {
    await open(async page => {
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      const next = page.locator('.ws-next')
      await expect(next).toHaveText('자세 만들기')
      const menu = page.locator('.ws-crumb-menu').first()
      await menu.click()
      await page.getByRole('menuitem', { name: '시트 그림으로 만들기' }).click()
      await expect(next).toHaveText('계획 요청 · AI')
      await next.click()
      await expect(page.locator('.ws-state')).toHaveText(/^계획 확인 · /, { timeout: 60000 })
      const asset = await openAsset(fixture.library, assetId)
      const old = new StageStore<PixelDocument>(asset, 'motion-' + asset.meta.motions['걷기'])
      const before = await readMotion(old)
      await menu.click()
      await page.getByRole('menuitem', { name: '새 과정으로 다시 만들기' }).click()
      const screen = page.locator('.motion-pose')
      await expect(screen).toContainText('걷기 / 자세')
      const { copies } = JSON.parse(await readFile(join(asset.dir, 'motion-look.json'), 'utf8'))
      const { document } = await openLibraryDoc(fixture.library, 'motion', copies[0].id)
      if (document.kind !== 'motion') throw new Error('동작 사본이 없습니다.')
      expect(document.cuts).toEqual(before.aiPlan!.cuts.map(c => ({
        id: c.cutId, label: c.poseText, ms: c.durationMs, air: false, support: [c.supportFoot === 'left' ? 'foot_l' : 'foot_r']
      })))
      expect((await openAsset(fixture.library, assetId)).meta.motions).toEqual(asset.meta.motions)
      await screen.getByText('▶ 원래 속도').click()
      await screen.locator('.primary').click()
      await expect(screen.getByRole('status')).toContainText('키 확정', { timeout: 30000 })
      expect((await openAsset(fixture.library, assetId)).meta.motions['걷기']).not.toBe(asset.meta.motions['걷기'])
      expect(await readMotion(old)).toEqual(before)
    })
  } finally {
    await fixture.dispose()
  }
})
