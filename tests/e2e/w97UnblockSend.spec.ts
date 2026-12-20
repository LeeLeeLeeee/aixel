import { expect, test } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { libraryPaths } from '../../src/core/library'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import type { GameProfile } from '../../src/core/profile'
import { StageStore } from '../../src/core/stage'
import { defaultsFor, readCharacterSpec, writeCharacterSpec } from '../../src/core/stages/character'
import { exportStageOf } from '../../src/core/stages/kinds'
import { versionRef } from '../../src/core/stages/state'
import { EXPORT_IPC } from '../../src/shared/api'
import { DIRECTIONS_STAGE, withFlips } from '../../src/shared/rig'
import { STAGE_SETUP_IPC } from '../../src/shared/stageSetup'
import { pauseIpc } from './taskFixture'
import { tallCopy } from './w81AssetFixture'
import { openStage } from './w82Tabs'

const sideDirection = '옆모습 1장 · 게임에서 왼쪽을 볼 때 좌우 반전'

for (const scenario of [
  { name: '프로필 없는 옆모습', file: 'side', expected: [sideDirection] },
  { name: '프로필이 옆모습으로 바뀐 쿼터뷰', file: 'quarter-changed', linked: true, expected: ['기준 방향 1장'] },
  { name: '방향 세트가 있는 쿼터뷰', file: 'quarter', hasSet: true, expected: ['✓오른쪽 위', '✓왼쪽 아래', '✓왼쪽 위'] },
  { name: '미리보기와 옆모습 프로필이 늦게 오는 경우', file: 'side-delayed', linked: true, delayed: true, expected: [sideDirection] }
]) {
  test(`W97 ⑥ ${scenario.name}에서 방향과 보내기 단추 확인`, async () => {
    const { fixture, assetId, open } = await tallCopy('W97 방향 확인')
    try {
      const gameId = 'w97-send-directions'
      const gameName = '옆모습 시험 게임'
      const profile: GameProfile = {
        schemaVersion: 1, gameId, name: gameName, version: 2, view: 'side', camera: 'side',
        tileSize: { width: 32, height: 32 }, palette: null, style: null, referenceHeight: 64, characters: [], items: []
      }
      const asset = await openAsset(fixture.library, assetId)
      const spec = await readCharacterSpec(asset)
      if (scenario.linked) {
        const original: GameProfile = scenario.delayed ? profile : { ...profile, version: 1, view: 'top', camera: 'quarter' }
        await writeCharacterSpec(asset, { ...spec, profile: original, defaults: defaultsFor(original) })
        await writeFile(join(asset.dir, 'meta.json'), JSON.stringify({ ...asset.meta, profile: { gameId, version: original.version } }))
        await writeFile(join(libraryPaths.profiles(fixture.library.root), gameId + '.json'), JSON.stringify(profile))
      } else {
        await writeCharacterSpec(asset, { ...spec, profile: null, defaults: defaultsFor(null) })
        await writeFile(join(asset.dir, 'meta.json'), JSON.stringify({ ...asset.meta, profile: null }))
      }

      if (scenario.hasSet) {
        const baseStage = await exportStageOf(asset)
        if (!baseStage) throw new Error('기준 단계 없음')
        const base = await new StageStore<PixelDocument>(asset, baseStage).latestVersion()
        if (!base) throw new Error('기준 판 없음')
        const directions = new StageStore<PixelDocument>(asset, DIRECTIONS_STAGE)
        const document = {
          ...base.document,
          directions: withFlips({ set: 'quarter', base: 'se', drawn: { ne: base.document.frames[0].id }, flip: {} })
        }
        const input = versionRef(asset, base)
        await directions.createDraft(document, 'human', { inputs: [input], startedFrom: input })
        await directions.commitVersion('human')
      }

      await open(async (page, app) => {
        await page.setViewportSize({ width: 1440, height: 900 })
        await page.getByRole('button', { name: '톨', exact: true }).first().click()
        await expect(page.locator('.ws-map')).toBeVisible()
        const box = page.getByRole('dialog', { name: '확인 칸' })
        const direction = box.getByText('방향', { exact: true })
        const directionLabels = direction.locator('xpath=following-sibling::dd[1]/span')
        const close = box.getByRole('button', { name: '닫기', exact: true })
        const send = box.getByRole('button', { name: '보내기', exact: true })
        const buttonBoxes = () => Promise.all([close.boundingBox(), send.boundingBox()])
        try {
          if (scenario.delayed) {
            const waitingPreview = await pauseIpc(app, EXPORT_IPC.inspectCharacterSend, { all: true })
            const waitingProfile = await pauseIpc(app, STAGE_SETUP_IPC.listProfiles, { all: true })
            await openStage(page, /^보내기/)
            await Promise.all([waitingPreview.wait(), waitingProfile.wait()])
            await expect(send).toBeDisabled()
            const initialButtons = await buttonBoxes()
            const initialDirection = await direction.count() ? await direction.boundingBox() : null
            await waitingPreview.resume()
            await expect(send).toBeEnabled()
            await expect(box).toContainText('game-workbench')
            const beforeProfile = await buttonBoxes()
            await waitingProfile.resume()
            await expect(box).toContainText(gameName)
            expect(await buttonBoxes(), '프로필 전후 단추 위치').toEqual(beforeProfile)
            expect(beforeProfile, '미리보기 전후 단추 위치').toEqual(initialButtons)
            expect(initialDirection, '미리보기 전후 방향 위치').toEqual(await direction.boundingBox())
          } else {
            await openStage(page, /^보내기/)
          }
          await expect(box).toContainText(scenario.linked ? gameName : 'game-workbench')
          await expect(box).toContainText('기준 그림 1판')
          await expect(box).toContainText('동작 없음 · 자세만')
          await expect(box.locator('dt')).toHaveText(['받는 곳', '보낼 판', '동작', '방향'])
          await expect(directionLabels).toHaveText(scenario.expected)
        } finally {
          const file = `09-01-${scenario.file}.png`
          const dir = process.env.W97_WALK_SHOTS
          await page.screenshot({ path: dir ? join(dir, file) : test.info().outputPath(file), scale: 'css', animations: 'disabled' })
        }
      })
    } finally {
      await fixture.dispose()
    }
  })
}
