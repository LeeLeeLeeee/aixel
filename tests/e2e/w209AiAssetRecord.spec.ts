import { _electron as electron, expect, test } from '@playwright/test'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createAsset } from '../../src/core/asset'
import { createLibrary } from '../../src/core/library'
import { encodePng } from '../../src/core/png'
import { registerBuiltinMethods } from '../../src/core/methods'
import { createUiAsset } from '../../src/core/methods/ui'
import { StageStore } from '../../src/core/stage'
import { cellsImage } from '../../src/core/methods/ui/picture'
import { basicUiParts, UI_STAGE, unpackPicture } from '../../src/shared/ui'

const date = '2026-12-24T12:00:00.000Z'
const runId = '20261224120000-01020304'
const editId = 'b264eacd-8f22-47b0-8681-82fa92192029'

async function put(file: string, value: unknown) {
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, JSON.stringify(value))
}

test('설치 판의 기록, UI, 색 변형과 옛 에셋을 보고 안전한 CSV로 저장한다', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-ai-record-'))
  try {
    const lib = await createLibrary(join(temp, 'library'), '등불 사냥꾼 에셋')
    const game = join(temp, 'game')
    const emptyGame = join(temp, 'empty')
    const config = join(temp, 'config.json')
    await put(config, { games: [{ id: 'lantern', path: game, name: '등불 사냥꾼' }, { id: 'empty', path: emptyGame, name: '빈 게임' }] })
    await put(join(emptyGame, 'project.godot'), '')
    await put(join(game, 'project.godot'), '')
    await put(join(game, '.workbench/settings.json'), { characterDir: 'assets/characters' })

    const original = await createAsset(lib, { name: '창병', kind: 'character', method: 'pixel' })
    const variant = await createAsset(lib, { name: '숲빛 창병', kind: 'character', method: 'pixel', variantOf: { assetId: original.meta.assetId, version: 1 } })
    const ui = await createAsset(lib, { name: '등불 UI', kind: 'ui', method: 'ui' })
    const knight = await readFile('tests/fixtures/w133-pose/knight100-e.png')
    for (const asset of [original, variant, ui]) {
      const isUi = asset === ui
      const stageId = isUi ? '01-ui' : '01-design'
      const stage = join(asset.dir, 'stages', stageId)
      const installed = join(game, isUi ? 'assets/ui' : 'assets/characters', asset.meta.name)
      const source = { type: 'asset-tool', libraryId: lib.info.libraryId, assetId: asset.meta.assetId, exportVersion: 1 }
      await put(join(installed, '.workbench-registration'), { kind: asset.meta.kind, source })
      await put(join(installed, 'asset.json'), { kind: asset.meta.kind, name: asset.meta.name })
      await writeFile(join(installed, '기준그림.png'), isUi ? encodePng(cellsImage(unpackPicture(basicUiParts(null).window.picture))) : knight)
      await put(join(asset.dir, 'sent-to-games/lantern/v1.json'), {
        exportVersion: 1, stages: [{ stageId, version: 1, documentHash: 'first' }]
      })
      await put(join(stage, 'versions/v1.json'), {
        stageId, version: 1, documentHash: 'first', committedAt: date, runId, committedBy: 'human'
      })
      await put(join(stage, 'versions/v2.json'), {
        stageId, version: 2, documentHash: 'second', committedAt: '2026-12-24T13:00:00.000Z'
      })
      if (asset !== variant) await put(join(asset.dir, 'runs', runId, 'run.json'), { view: {
        runId, target: { stageId }, startedAt: date, worker: { choice: { tool: 'codex', model: isUi ? 'gpt-5.4-mini' : 'gpt-5.4' } }
      } })
      if (asset === original) await put(join(stage, 'edits', editId + '.json'), {
        author: 'human', at: date, beforeHash: 'before', afterHash: 'first', changes: [{}]
      })
    }
    const builtIn = await createUiAsset(lib, { name: '기본 UI', request: '', parts: ['window'], profile: null, palette: null })
    const builtInVersion = await new StageStore(builtIn, UI_STAGE).commitVersion('human')
    const builtInDir = join(game, 'assets/ui', builtIn.meta.name)
    await put(join(builtInDir, '.workbench-registration'), {
      kind: 'ui', source: { type: 'asset-tool', libraryId: lib.info.libraryId, assetId: builtIn.meta.assetId, exportVersion: 1 }
    })
    await put(join(builtInDir, 'asset.json'), { kind: 'ui', parts: { window: { file: 'window.png' } } })
    await writeFile(join(builtInDir, 'window.png'), encodePng(cellsImage(unpackPicture(basicUiParts(null).window.picture))))
    await put(join(builtIn.dir, 'sent-to-games/lantern/v1.json'), {
      exportVersion: 1, stages: [{ stageId: UI_STAGE, version: 1, documentHash: builtInVersion.documentHash }]
    })
    const legacy = join(game, 'assets/characters', 'old-guard')
    await put(join(legacy, 'asset.json'), { kind: 'prop', name: '=옛 성문' })
    await writeFile(join(legacy, '기준그림.png'), knight)
    // 스킬은 그림이 아니라 값이라 세지 않는다.
    await put(join(game, 'assets/skills/slash.json'), { name: '베기' })
    await createAsset(lib, { name: '아직 보내지 않은 그림', kind: 'character', method: 'pixel' })

    const csvPath = join(temp, 'record.csv')
    const app = await electron.launch({
      args: ['.', '--user-data-dir=' + join(temp, 'electron')],
      env: { ...process.env, AIXEL_LIBRARY: lib.root, AIXEL_WORKBENCH_CONFIG: config }
    })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1280, height: 900 })
      await page.getByRole('tab', { name: 'AI 기록' }).click()
      const select = page.getByRole('combobox', { name: '게임' })
      await select.selectOption('lantern')
      const table = page.getByRole('table', { name: 'AI를 쓴 에셋 기록' })
      await expect(page.getByText('에셋 5개', { exact: true })).toBeVisible()
      await expect(page.getByText('AI 씀 3개 · AI 안 씀 1개 · 기록 없음 1개')).toBeVisible()
      expect((await table.boundingBox())?.width).toBeGreaterThan(900)
      await expect(table.locator('img')).toHaveCount(5)
      await expect(table.getByText('아직 보내지 않은 그림')).toHaveCount(0)
      const variantRows = table.locator('tbody').filter({ hasText: '숲빛 창병' })
      const recolor = variantRows.getByRole('row').filter({ hasText: '색만 바꿈' })
      await expect(recolor.getByText('AI 안 씀', { exact: true })).toBeVisible()
      await expect(variantRows.getByText('원본 · 창병')).toBeVisible()
      await expect(variantRows.getByText('gpt-5.4', { exact: true })).toBeVisible()
      await expect(variantRows.getByText('고침', { exact: true })).toBeVisible()
      await expect(table.locator('tbody').filter({ hasText: '등불 UI' }).getByText('gpt-5.4-mini')).toBeVisible()
      await expect(table.locator('tbody').filter({ hasText: '=옛 성문' }).getByText('기록 없음')).toBeVisible()
      const shots = process.env.AIXEL_E2E_SHOTS
      if (shots) await page.screenshot({ path: join(shots, 'w209-ai-asset-record.png') })
      await app.evaluate(({ dialog }, filePath) => {
        dialog.showSaveDialog = async () => ({ canceled: false, filePath })
      }, csvPath)
      await page.getByRole('button', { name: 'CSV 저장' }).click()
      await expect(page.getByText('CSV를 저장했습니다.')).toBeVisible()
      const csv = await readFile(csvPath)
      expect(csv.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]))
      expect(csv.toString()).toContain('"\'=옛 성문","소품"')
      expect(csv.toString()).toContain('"숲빛 창병","캐릭터","","색만 바꿈","AI 안 씀",""')
      expect(csv.toString()).toContain('"숲빛 창병","캐릭터","창병","시안","codex","gpt-5.4","' + date + '","고침"')
      await select.selectOption('empty')
      await expect(page.getByText('이 게임에 들어간 에셋이 없습니다.')).toBeVisible()
      await expect(page.getByRole('button', { name: 'CSV 저장' })).toBeDisabled()
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
