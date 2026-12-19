import { _electron as electron, expect, test } from '@playwright/test'
import { writeTestSettings } from './taskFixture'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createEffectSet, setPhaseEffect } from '../../src/core/effectSets'
import { writeJsonAtomic } from '../../src/core/fsx'
import { createLibrary, libraryPaths } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { colors, explosion, layeredEffect, magicCircle } from '../fixtures/layeredEffects'

test('M38 E3: 시전 칸 마법진과 맞음 칸 폭발을 이어 보고, 레이어 그림까지 묶음으로 보낸다', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-m38e3-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const circle = await layeredEffect(lib, '불기둥 마법진', magicCircle)
    const blast = await layeredEffect(lib, '폭발', explosion)
    const setId = await createEffectSet(lib, { template: 'empty', name: '불기둥' })
    await setPhaseEffect(lib, setId, 'cast', circle)
    await setPhaseEffect(lib, setId, 'hit', blast)
    await writeJsonAtomic(join(libraryPaths.profiles(lib.root), 'ember-miner.json'), {
      schemaVersion: 1, gameId: 'ember-miner', version: 1, view: 'side', tileSize: { width: 16, height: 16 },
      palette: colors, style: null, referenceHeight: 44, characters: [], items: []
    })

    await writeTestSettings(join(temp, 'user-data'))
    const app = await electron.launch({ args: ['.', `--user-data-dir=${join(temp, 'user-data')}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.getByRole('tab', { name: '스킬 그림 묶음', exact: true }).click()
      await page.getByRole('region', { name: '스킬 그림 묶음' }).getByRole('button', { name: '불기둥', exact: true }).click()
      await expect(page.getByRole('region', { name: '시전' }).getByText('레이어 · 1판')).toBeVisible()
      await page.getByRole('group', { name: '묶음 단계' }).getByRole('button', { name: '맞음', exact: true }).click()
      await expect(page.getByRole('region', { name: '맞음' }).getByText('레이어 · 1판')).toBeVisible()

      // 이어 보기: the layered cast plays, then the layered hit; the stage picture changes while the cast plays.
      const preview = page.getByRole('region', { name: '이어 보기' })
      await expect(preview.locator('.effect-set-strip span')).toHaveText([/^시전 \d+ms$/, /^맞음 \d+ms$/])
      const caption = page.getByTestId('fxs-caption')
      const next = preview.getByRole('button', { name: '컷 ▶', exact: true })
      await next.scrollIntoViewIfNeeded()
      const seen: string[] = []
      const castShots = new Set<string>()
      for (let i = 0; i < 400 && !seen.includes('맞음'); i++) {
        const text = (await caption.textContent()) ?? ''
        if (text && seen.at(-1) !== text) seen.push(text)
        if (text === '시전' && castShots.size < 3) castShots.add((await page.getByTestId('effect-stage-canvas').screenshot()).toString('base64'))
        await next.click()
      }
      expect(seen.filter((t) => t !== '동작')).toEqual(['시전', '맞음'])
      expect(castShots.size).toBeGreaterThan(1)

      await page.getByRole('button', { name: '게임에 보내기', exact: true }).click()
      const dialog = page.getByRole('dialog', { name: '게임에 보내기 · 불기둥' })
      await dialog.getByLabel('검사 기준 게임').selectOption('ember-miner')
      // M42: 취소 stays on one line beside the send button (it was squeezed into 취/소).
      const cancel = dialog.getByRole('button', { name: '취소', exact: true })
      const lines = await cancel.evaluate((button) => {
        const range = document.createRange()
        range.selectNodeContents(button)
        return new Set(Array.from(range.getClientRects(), ({ top }) => Math.round(top))).size
      })
      expect(lines).toBe(1)
      await expect(dialog.getByText('그림 시트 3장 (떠오르는 빛 60컷, 빛 띠 16컷, 원 문양 4컷)')).toBeVisible()
      await expect(dialog.getByText('그림 시트 1장 (폭발 6컷) + 값 층 3 (충격선, 불똥, 연기)')).toBeVisible()
      const checks = dialog.getByRole('list', { name: '레이어 이펙트 검사' })
      await expect(checks.getByText('불기둥 마법진 · 원 문양: 정한 시간 3000ms → 실제 3360ms 보임 (한 바퀴 480ms)')).toBeVisible()
      await expect(checks.getByText('폭발 · 한 번 터지는 값 레이어 3개는 값 그대로 보내고 game-workbench가 굽습니다')).toBeVisible()
      await expect(checks.getByText('폭발 · 레이어 이름표가 게임 규칙에 맞음 (영문 소문자로 시작)')).toBeVisible()
      await dialog.getByRole('button', { name: '게임에 보내기', exact: true }).click()
      await expect(dialog.getByRole('button', { name: '보냄', exact: true })).toBeDisabled()

      const manifest = JSON.parse(await readFile(join(libraryPaths.export(lib.root, setId), 'export.json'), 'utf8')) as { files: Record<string, string> }
      expect(Object.keys(manifest.files)).toEqual(expect.arrayContaining([
        `effects/${circle}/layers/rune.png`, `effects/${circle}/layers/band.png`, `effects/${circle}/layers/rise.png`, `effects/${blast}/layers/blast.png`
      ]))
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
