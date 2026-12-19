import { expect, test } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { libraryPaths } from '../../src/core/library'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { StageStore } from '../../src/core/stage'
import { exportStageOf } from '../../src/core/stages/kinds'
import { versionRef } from '../../src/core/stages/state'
import { DIRECTIONS_STAGE, withFlips } from '../../src/shared/rig'
import { tallCopy } from './w81AssetFixture'
import { openStage } from './w82Tabs'

for (const camera of ['side', 'quarter'] as const) {
  test(`W97 ⑥ ${camera} 자세만 보내기에서 동작 다음에 방향 표시`, async () => {
    const { fixture, assetId, open } = await tallCopy('W97 방향 확인')
    try {
      const gameId = 'w97-send-directions'
      const profile = {
        schemaVersion: 1, gameId, name: camera === 'side' ? '옆모습 시험 게임' : '쿼터뷰 시험 게임',
        version: 1, view: camera === 'side' ? 'side' : 'top', camera,
        tileSize: { width: 32, height: 32 }, palette: null, style: null, referenceHeight: 64, characters: [], items: []
      }
      const asset = await openAsset(fixture.library, assetId)
      await writeFile(join(libraryPaths.profiles(fixture.library.root), gameId + '.json'), JSON.stringify(profile))
      await writeFile(join(asset.dir, 'meta.json'), JSON.stringify({ ...asset.meta, profile: { gameId, version: 1 } }))

      if (camera === 'quarter') {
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

      await open(async (page) => {
        await page.setViewportSize({ width: 1440, height: 900 })
        await page.getByRole('button', { name: '톨', exact: true }).first().click()
        await openStage(page, /^보내기/)
        const box = page.getByRole('dialog', { name: '확인 칸' })
        await expect(box).toContainText(profile.name)
        await expect(box).toContainText('기준 그림 1판')
        await expect(box).toContainText('동작 없음 · 자세만')
        try {
          await expect(box.locator('dt')).toHaveText(['받는 곳', '보낼 판', '동작', '방향'])
          const directionLabels = box.locator('dt').filter({ hasText: /^방향$/ }).locator('xpath=following-sibling::dd[1]/span')
          await expect(directionLabels).toHaveText(camera === 'side'
            ? ['옆모습 1장 · 게임에서 왼쪽을 볼 때 좌우 반전']
            : ['✓오른쪽 위', '✓왼쪽 아래', '✓왼쪽 위'])
        } finally {
          const file = `09-01-${camera}.png`
          const dir = process.env.W97_WALK_SHOTS
          await page.screenshot({ path: dir ? join(dir, file) : test.info().outputPath(file), scale: 'css', animations: 'disabled' })
        }
      })
    } finally {
      await fixture.dispose()
    }
  })
}
