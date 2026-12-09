import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { CellsChange } from '../../src/core/methods/pixel/cells'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { layerGrid } from '../../src/core/methods/pixel/grid'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { createMotion } from '../../src/core/stages/motions'
import type { AixelRunsApi, RunTask } from '../../src/shared/runs'

// M22 R4 pin: the motion screen's result, before and after each way it can go (버리기, 받아들이기), and a 고른 곳 run
// whose cell the person changed meanwhile (겹친 칸 picked, then 받아들이기). Recorded before R4 (motionReview.json).
// Run with AIXEL_SNAPSHOT_WRITE=1 to write the record again.

const SKIN = '#ecb572'
const BLUE = '#5a88a8'
const PALE = '#e8e0c8'
const RECORD = resolve('tests/e2e/motionReview.json')
const pythonPath = process.env.AIXEL_TEST_PYTHON

interface Shot { status: string; layout: string; buttons: string[]; fields: string[] }

async function shot(page: Page): Promise<Shot> {
  return page.evaluate(() => {
    const clean = (text: string | null | undefined): string => (text ?? '').replace(/\s+/g, ' ').trim()
    const root = document.querySelector('.motion-layout')
    return {
      status: clean(document.querySelector('.motion-status-slot')?.textContent),
      layout: clean(root?.textContent),
      buttons: Array.from(document.querySelectorAll<HTMLButtonElement>('.motion-heading button, .motion-layout button'))
        .map((b) => `${clean(b.textContent)}${b.disabled ? ' [꺼짐]' : ''}`),
      fields: Array.from(document.querySelectorAll<HTMLInputElement>('.motion-layout input, .motion-layout textarea, .motion-layout select')).map((f) => f.value)
    }
  })
}

test('M22 R4: 동작 화면의 결과 받기, 버리기, 겹친 칸 고르기가 기록과 같다', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON: 한 장 움직이기 is the app\'s script')
  test.setTimeout(240_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-motion-review-'))
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const reference = blankImage(32, 32)
    for (let y = 8; y < 27; y++) for (let x = 11; x < 22; x++) setPixel(reference, x, y, y < 15 ? SKIN : BLUE)
    const png = join(temp, '기준그림.png')
    await writeFile(png, encodePng(reference))
    const { assetId } = await importPicture(lib, png, { name: '인형', palette: [SKIN, BLUE, PALE] })
    const asset = await openAsset(lib, assetId)
    await new StageStore(asset, '04-touch').commitVersion('human')
    const { stageId } = await createMotion({ root: lib.root, assetId }, { name: '흔들기', description: '몸을 좌우로 흔듭니다.', frameCount: 2, loop: true })
    const userData = join(temp, 'user-data')
    await mkdir(userData)
    await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ pythonPath, agyDraw: false }))
    const bin = join(temp, 'bin')
    const plan = join(temp, 'plan.json')
    await mkdir(bin)
    await writeFile(plan, '{"edits":[]}')
    await writeFile(join(bin, 'codex'), `#!/bin/sh\nFAKE_PLAN="$(cat '${plan}')" exec node '${resolve('tests/fixtures/fake-cli.mjs')}' "$@"\n`)
    await chmod(join(bin, 'codex'), 0o755)

    app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: lib.root, PATH: `${bin}:${process.env.PATH ?? ''}` } })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 900 })
    const shots: Record<string, Shot> = {}
    const record = async (name: string): Promise<void> => {
      await page.waitForTimeout(1500)
      shots[name] = await shot(page)
    }
    const button = (name: string) => page.locator('.motion-layout').getByRole('button', { name, exact: true })

    await page.getByRole('button', { name: '인형', exact: true }).click()
    await page.getByRole('button', { name: '동작', exact: true }).click()
    await page.getByRole('button', { name: '흔들기', exact: true }).click()
    await page.getByLabel('만드는 방법').selectOption('hold')
    await page.getByLabel('컷 1 자세').fill('그대로 섭니다')
    await page.getByLabel('컷 2 자세').fill('몸을 기울입니다')
    const approve = button('계획 승인하고 컷 만들기')
    await approve.click()
    await expect(button('받아들이기')).toBeEnabled({ timeout: 30_000 })
    await record('결과 기다림')
    await button('버리기').click()
    await expect(button('받아들이기')).toHaveCount(0)
    await record('버리기 뒤')
    await approve.click()
    await expect(button('받아들이기')).toBeEnabled({ timeout: 30_000 })
    await button('받아들이기').click()
    await expect(button('받아들이기')).toHaveCount(0)
    await record('받아들이기 뒤')

    // A 고른 곳 run on cut 1 that waits after its edit; the person changes the same cell meanwhile.
    const stage = new StageStore<PixelDocument>(asset, stageId)
    const { document } = await stage.readDraft()
    const body = document.layers.find((layer) => layer.kind === 'pixel')
    if (!body) throw new Error('픽셀 레이어가 없습니다')
    const frameId = document.frames[0].id
    const gridOf = async (doc: PixelDocument) => layerGrid(doc, { blobs: asset.blobs }, doc.layers.find((layer) => layer.id === body.id)!, frameId)
    const grid = await gridOf(document)
    const filled = grid.cells.findIndex((cell) => cell === SKIN)
    const cell = { x: filled % grid.width, y: Math.floor(filled / grid.width) }
    await writeFile(plan, JSON.stringify({ edits: [[{ ...cell, before: SKIN, after: BLUE }]], waitAfterFirstMs: 8000 }))
    const task: RunTask = { kind: 'redo', redo: { kind: 'painted', reason: '머리 한 칸을 파랗게', cells: [cell] } }
    const started = await page.evaluate(async ({ root, assetId, stageId, task, seen, editorSelection }) => {
      const { aixelRuns } = globalThis as unknown as { aixelRuns: AixelRunsApi }
      return aixelRuns.startRun({
        target: { root, assetId, stageId }, task, worker: { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } }, seenDraftHash: seen, editorSelection
      })
    }, { root: lib.root, assetId, stageId, task, seen: documentHash(document), editorSelection: { frameId, layerId: body.id } })
    expect(started.ok, JSON.stringify(started)).toBe(true)
    await expect(page.locator('.motion-card[aria-label="실행 중"]')).toBeVisible({ timeout: 20_000 })
    const now = await stage.readDraft()
    const mine: CellsChange = { type: 'cells', layerId: body.id, frameId, cells: [{ ...cell, before: SKIN, after: PALE }] }
    await stage.applyEdit({ author: 'human', reason: '손으로 고침', baseHash: documentHash(now.document), changes: [mine] })
    await expect(page.getByText('겹친 칸 1개를 먼저 고르세요', { exact: true })).toBeVisible({ timeout: 60_000 })
    await record('겹친 칸 고르기 전')
    await page.getByRole('button', { name: '모두 AI 것' }).click()
    await record('겹친 칸 AI 것')
    await button('받아들이기').click()
    await expect(button('받아들이기')).toHaveCount(0)
    await record('겹친 칸 받아들이기 뒤')
    expect((await gridOf((await stage.readDraft()).document)).cells[filled]).toBe(BLUE)

    if (process.env.AIXEL_SNAPSHOT_WRITE) await writeFile(RECORD, `${JSON.stringify(shots, null, 2)}\n`)
    const saved = JSON.parse(await readFile(RECORD, 'utf8')) as Record<string, Shot>
    for (const name of Object.keys(saved)) expect(shots[name], name).toEqual(saved[name])
    expect(Object.keys(shots)).toEqual(Object.keys(saved))
  } finally {
    await app?.close()
    await rm(temp, { recursive: true, force: true })
  }
})
