/**
 * M41 T2: 06 움직임 in the app. A words-only tileset confirmed through 05 turns motion on from the asset row, runs 06,
 * takes a pattern from a fake Codex, plays the island, confirms and sends; the bundle carries `motion/`.
 */
import { _electron as electron, expect, test } from '@playwright/test'
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createLibrary, libraryPaths } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { blankImage, encodePng } from '../../src/core/png'
import { acceptPixelStage, appendDesignCandidates, confirmStage, openStage, pickCandidate, prepareStageRun, runPixelStage } from '../../src/core/stages'
import { createKindAsset } from '../../src/core/stages/kinds'
import { tilesetReferencePng } from '../../src/core/kinds/tileReferences'
import type { StageTarget } from '../../src/shared/stages'
import type { TilesetSettings } from '../../src/shared/tileKinds'
import { openNewAsset } from './newAsset'

const pythonPath = process.env.AIXEL_TEST_PYTHON
test.skip(!pythonPath, 'AIXEL_TEST_PYTHON runs 02, 03 and the tile scripts')

const settings: TilesetSettings = {
  tileSize: 16, view: 'top-down', layout: 16, upper: { source: 'words', description: '풀' }, lower: { source: 'words', description: '물' }
}

/** A fake `codex` on PATH: copies one prepared pattern into the run folder gen.sh gives it with -C. */
async function fakeCodex(folder: string): Promise<string> {
  const bin = join(folder, 'bin')
  await mkdir(bin)
  const pattern = blankImage(64, 64)
  for (let i = 0; i < 64 * 64; i++) pattern.data.set((i % 64 + Math.floor(i / 64)) % 8 < 4 ? [47, 95, 143, 255] : [154, 165, 184, 255], i * 4)
  await writeFile(join(folder, 'pattern.png'), encodePng(pattern))
  const script = `#!/bin/sh
dir=""
while [ $# -gt 0 ]; do
  if [ "$1" = "-C" ]; then dir="$2"; shift; fi
  shift
done
mkdir -p "$dir/out"
cp "${join(folder, 'pattern.png')}" "$dir/out/candidate-1.png"
echo "그렸습니다"
`
  await writeFile(join(bin, 'codex'), script)
  await chmod(join(bin, 'codex'), 0o755)
  return bin
}

test('움직임: 켜기 → 실행 → Codex 무늬 → 재생 → 확정 → 보내기', async () => {
  test.setTimeout(240_000)
  registerBuiltinMethods()
  const folder = await mkdtemp(join(tmpdir(), 'aixel-e2e-m41-'))
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const lib = await createLibrary(join(folder, 'lib'), '움직임 시험')
    const { asset } = await createKindAsset({ root: lib.root, name: '강가 풀밭', request: '풀밭 사이로 강이 흐름', gameId: null, settings: { kind: 'tileset', tileset: settings } })
    const target = (stageId: string): StageTarget => ({ root: lib.root, assetId: asset.meta.assetId, stageId })
    const draftHash = async (stageId: string) => (await openStage(target(stageId))).draft!.documentHash
    const run = async (stageId: string) => {
      const prepared = await prepareStageRun({ target: target(stageId), worker: { type: 'app', job: 'script', name: '픽셀 변환' }, task: { kind: 'stage' },
        seenDraftHash: (await openStage(target(stageId))).draft?.documentHash ?? null }, { pythonPath, resourceRoot: resolve('.') })
      await acceptPixelStage(prepared, await runPixelStage(prepared, join(folder, `run-${stageId}`)), `${stageId}-run`)
    }
    const [candidate] = await appendDesignCandidates(target('01-design'), [{ bytes: tilesetReferencePng(settings, 1), runId: 'design', tool: 'codex' }])
    await confirmStage(target('01-design'), (await pickCandidate(target('01-design'), candidate.id)).draft!.documentHash)
    for (const stageId of ['02-pixel', '03-clean']) {
      await run(stageId)
      await confirmStage(target(stageId), await draftHash(stageId))
    }
    await openStage(target('04-touch'))
    await confirmStage(target('04-touch'), await draftHash('04-touch'))
    await run('05-tileset')
    await confirmStage(target('05-tileset'), await draftHash('05-tileset'))

    const userData = join(folder, 'user-data')
    await mkdir(userData)
    await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ pythonPath, agyDraw: false }))
    const bin = await fakeCodex(folder)
    app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: lib.root, PATH: `${bin}:${process.env.PATH}` } })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 900 })
    const dir = process.env.AIXEL_E2E_SHOTS
    const shot = async (name: string) => { if (dir) await page.screenshot({ path: join(dir, `${name}.png`) }) }
    const button = (name: string) => page.getByRole('button', { name, exact: true })

    // 새 타일셋 요청에도 「움직임」을 고르는 칸이 있습니다.
    await openNewAsset(page)
    const form = page.locator('.new-screen')
    await form.getByRole('button', { name: '타일셋', exact: true }).click()
    const pick = form.getByRole('group', { name: '움직임' })
    await pick.getByRole('button', { name: '흐르는 물', exact: true }).click()
    await expect(form).toContainText('마무리 뒤에 「움직임」 단계가 붙습니다.')
    await pick.getByRole('button', { name: '없음', exact: true }).click()
    await button('그만두기').click()

    await button('강가 풀밭').click()
    const setting = page.locator('.tile-motion-setting')
    await setting.getByRole('button', { name: '흐르는 물', exact: true }).click()
    await expect(page.locator('.strip-box[title="움직임"]')).toBeVisible()
    await setting.getByRole('button', { name: '움직임 단계 열기 →' }).click()
    await button('실행').click()
    await expect(button('받아들이기')).toBeEnabled({ timeout: 60_000 })
    await button('받아들이기').click()

    const card = page.locator('section.tile-motion-card')
    await expect(card).toContainText('움직임을 처음 확정할 때까지 게임에는 마무리 1판')
    await expect(card).toContainText('무늬 없음')
    await card.getByRole('button', { name: 'Codex에 무늬 요청' }).click()
    const use = card.getByRole('button', { name: '후보 1 쓰기' })
    await expect(use).toBeVisible({ timeout: 60_000 })
    await use.click()
    await expect(card.locator('.chip')).toHaveText('굽기 맞음', { timeout: 60_000 })
    await expect(card).toContainText('출처: Codex 요청')
    const preview = card.locator('.motion-preview')
    // Measured from the card's top: a click may scroll the side panel, the card's inside must not move.
    const place = async () => {
      const [p, c] = [await preview.boundingBox(), await card.boundingBox()]
      return p && c ? { ...p, x: p.x - c.x, y: p.y - c.y } : null
    }
    const box = await place()
    await expect(card.getByRole('img', { name: '섬 움직임' })).toBeVisible()
    await expect(card).toContainText(/컷 \d\/8/)
    for (const tab of ['꺾인 강', '움직이는 곳 겹쳐 보기', '판 비교']) {
      await card.getByRole('button', { name: tab, exact: true }).click()
      expect(await place()).toEqual(box)
    }
    await card.getByRole('button', { name: '섬', exact: true }).click()
    await shot('m41-06-motion')
    await card.evaluate((element) => element.scrollIntoView())
    await shot('m41-06-motion-top')
    await card.getByRole('button', { name: '판 비교', exact: true }).click()
    await card.locator('.motion-preview').scrollIntoViewIfNeeded()
    await shot('m41-06-compare')
    await card.getByRole('button', { name: '섬', exact: true }).click()

    // 모양 고치기: the mask opens in the 2D editor and 「움직임에 넣기」 brings it back to 06, which bakes again.
    await card.getByRole('button', { name: '모양 고치기' }).click()
    await expect(page.getByText('움직임 · 움직이는 곳')).toBeVisible()
    await shot('m41-06-mask-editor')
    await button('움직임에 넣기').click()
    await expect(card).toBeVisible()
    await expect(card.locator('.chip')).toHaveText('굽기 맞음', { timeout: 60_000 })
    // codex-b 리뷰 막힘 2: 넣은 모양은 06에서 되돌리기 한 번으로 바로 전으로 돌아갑니다.
    await expect(card).toContainText('「움직이는 곳 고침」 전으로 돌아갑니다')
    await card.getByRole('button', { name: '되돌리기', exact: true }).click()
    await expect(card).toContainText('「Codex 무늬 후보를 무늬로 씀」 전으로 돌아갑니다', { timeout: 60_000 })
    await expect(card.locator('.chip')).toHaveText('굽기 맞음', { timeout: 60_000 })

    const confirmCard = page.locator('.confirm-card')
    const reason = confirmCard.getByRole('textbox')
    if (await reason.count()) await reason.first().fill('경계는 보고 확인함')
    await confirmCard.getByRole('button', { name: /^1판으로 확정/ }).click()
    await confirmCard.getByRole('button', { name: '게임에 보내기', exact: true }).click()
    await expect(page.locator('.asset-export')).not.toContainText('아직 안 보냄', { timeout: 60_000 })
    await expect(card).toContainText('game-workbench를 갱신해야 이 묶음을 받습니다.')

    const bundle = libraryPaths.export(lib.root, asset.meta.assetId)
    const files = (await readdir(bundle, { recursive: true })).map(String).sort()
    expect(files).toEqual(expect.arrayContaining(['tiles.png', 'lower.png', 'tileset.json', 'motion/tiles.png', 'motion/lower.png']))
    const json = JSON.parse(await readFile(join(bundle, 'tileset.json'), 'utf8'))
    expect(json.motion).toMatchObject({ version: 1, side: 'lower', cuts: 8, durations: Array(8).fill(200) })

    await setting.getByRole('button', { name: '없음', exact: true }).click()
    await setting.getByRole('button', { name: '끄기', exact: true }).click()
    await expect(page.getByRole('heading', { name: '마무리', exact: true })).toBeVisible()
    await expect(page.locator('.strip-box[title="움직임"]')).toHaveCount(0)
  } finally {
    await app?.close()
    await rm(folder, { recursive: true, force: true })
  }
})
