import { expect, test } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { openLibraryDoc } from '../../src/core/mannequinLibrary'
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
        if (camera !== 'side') return
        await screen.locator('.primary').click()
        await expect(screen.getByRole('status')).toContainText('키 확정', { timeout: 30000 })
        expect((await openAsset(fixture.library, assetId)).meta.motions['걷기']).toBeTruthy()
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
      expect((await openAsset(fixture.library, assetId)).meta.motions).toEqual({})
    })
  } finally {
    await fixture.dispose()
  }
})
