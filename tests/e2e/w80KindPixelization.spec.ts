import { expect, test, type Page } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { readJson, writeJsonAtomic } from '../../src/core/fsx'
import { registerBuiltinMethods } from '../../src/core/methods'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { appendDesignCandidates } from '../../src/core/stages'
import { createKindAsset, readKindRequest } from '../../src/core/stages/kinds'
import { resizePropCanvas } from '../../src/core/stages/propResize'
import { acceptPixelStage, prepareStageRun, runPixelStage } from '../../src/core/stages/runs'
import { documentHash, StageStore } from '../../src/core/stage'
import { createStyleDraft, publishStyleDraft } from '../../src/core/styles'
import { layerGrid } from '../../src/core/methods/pixel/grid'
import { writeRegionReferences } from '../../src/core/stages/regionReference'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import type { KindSettings } from '../../src/shared/kinds'
import type { DesignRedrawAction, StageTarget } from '../../src/shared/stages'
import type { StyleRef } from '../../src/shared/styles'
import { prepareFakeAi, prepareTaskFixture } from './taskFixture'
import { launchClassicTaskApp, openPage, pythonPath, workDir } from './w74Tasks'

const dark = '#14121a'
const mid = '#c0602e'
const light = '#ee9e68'
const palette = [dark, mid, light]
const item: KindSettings = { kind: 'item', item: { size: 32, held: false, madeFor: null } }
const settings: KindSettings[] = [
  item,
  { kind: 'prop', prop: { footprint: { cols: 2, rows: 1 }, tileSize: 16, heightAllowance: 1, shadow: false, view: 'side', light: null, exitFrame: false } },
  { kind: 'effect', effect: { frameWidth: 48, frameHeight: 40, frameCount: 6, durationMs: 80, loop: true } }
]

function unwrap<T>(response: { ok: true; view: T } | { ok: true; value: T } | { ok: false; error: string }): T {
  if (!response.ok) throw new Error(response.error)
  return 'view' in response ? response.view : response.value
}

function picture(kind: KindSettings['kind'], color: string, scale = 1) {
  const image = blankImage(20 * scale, 20 * scale)
  for (let y = 5 * scale; y < 13 * scale; y++) {
    for (let x = 4 * scale; x < 14 * scale; x++) setPixel(image, x, y, color)
  }
  if (kind === 'effect') {
    for (let y = 2 * scale; y < 3 * scale; y++) {
      for (let x = 16 * scale; x < 17 * scale; x++) setPixel(image, x, y, light)
    }
  }
  return encodePng(image)
}

const dataBytes = (src: string) => Buffer.from(src.split(',')[1], 'base64')

async function addDesign(root: string, settings: KindSettings, bytes: Uint8Array, styleRef?: StyleRef) {
  const { asset } = await createKindAsset({ root, name: '붉은 부품', request: '금속 테두리가 있는 붉은 부품', gameId: null, settings, styleRef })
  const requestPath = join(asset.dir, 'kind-request.json')
  const request = (await readKindRequest(asset))!
  const saved = await readJson(requestPath) as { styleSnapshotId?: string }
  await writeJsonAtomic(requestPath, { ...saved, defaults: { ...request.defaults, palette } })
  const target = { root, assetId: asset.meta.assetId, stageId: '01-design' }
  const runId = saved.styleSnapshotId ? 'style-design' : null
  if (runId) await writeJsonAtomic(join(asset.dir, 'runs', runId, 'prepared.json'), { design: { styleSnapshotId: saved.styleSnapshotId } })
  const [candidate] = await appendDesignCandidates(target, [{ bytes, runId }])
  return { asset, target, candidateId: candidate.id }
}

function designActions(page: Page, target: StageTarget, candidateId: string) {
  return {
    async act(action: DesignRedrawAction) {
      return unwrap(await page.evaluate(({ target, action }) => window.aixelDesignRedraw.act(target, action), { target, action })).candidates[candidateId]
    },
    async read() {
      return unwrap(await page.evaluate((target) => window.aixelDesignRedraw.read(target), target))
    },
    async preview() {
      const request = { candidateId, source: 'improved' as const }
      return unwrap(await page.evaluate(({ target, request }) => window.aixelDesignRedraw.preview(target, request), { target, request }))
    }
  }
}

async function runPixel(page: Page, target: StageTarget, dir: string, take: { candidateId: string; runId: string }) {
  const picked = await page.evaluate(({ target, candidateId }) => window.aixelStages.pickCandidate(target, candidateId), { target, ...take })
  if (!picked.ok || !picked.stage.draft) throw new Error(picked.ok ? '고른 시안의 작업본이 없습니다.' : picked.error)
  const confirmed = await page.evaluate(({ target, hash, take }) => window.aixelStages.confirmStage(target, hash, null, take),
    { target, hash: picked.stage.draft.documentHash, take })
  if (!confirmed.ok) throw new Error(confirmed.error)
  const prepared = await preparePixel(target)
  const result = await runPixelStage(prepared, dir)
  await acceptPixelStage(prepared, result, 'w80-02')
  return result
}

function preparePixel(target: StageTarget) {
  return prepareStageRun({
    target: { ...target, stageId: '02-pixel' }, seenDraftHash: null,
    task: { kind: 'stage' }, worker: { type: 'app', job: 'script', name: '픽셀' }
  }, { pythonPath })
}

for (const setup of settings) {
  test(`${setup.kind} 디자인 개선과 MCP 손질 결과를 02 픽셀로 넘깁니다`, async () => {
    registerBuiltinMethods()
    const fixture = await prepareTaskFixture('W80 종류 픽셀화')
    try {
      const dir = workDir(fixture)
      const lib = fixture.library
      const style = setup.kind === 'effect' ? await publishStyleDraft(lib, (await createStyleDraft(lib)).draftId, {
        name: '불꽃 화풍', description: '작은 불꽃', paletteRef: null, representativeImages: [],
        pixelization: { outline: { mode: 'one-color', color: dark }, dithering: 'off', edgeMidtones: false }
      }) : undefined
      const { asset, target, candidateId } = await addDesign(lib.root, setup, picture(setup.kind, dark), style)
      const improved = picture(setup.kind, mid, setup.kind === 'prop' ? 4 : 1)
      const improvedPath = join(dir, 'improved.png')
      await writeFile(improvedPath, improved)
      const ai = await prepareFakeAi(dir)
      const feature = { name: '붉은 면', note: '가운데의 사각형 붉은 면', box: { x: 4, y: 5, width: 10, height: 8 } }
      await ai.setPlan({ style: { features: { json: [feature] }, redraw: { png: improvedPath } } })
      const app = await launchClassicTaskApp(fixture.userData, target.root, ai.env, { defaultTool: 'agy' })
      try {
        const page = await openPage(app)
        const { act, read, preview } = designActions(page, target, candidateId)
        const request = { ...target, candidateId }
        const features = unwrap(await page.evaluate((args) => window.aixelStyles.suggestFeatures(args), request))
        expect(features).toEqual([{ id: 'feature-1', ...feature }])
        const redraw = { ...request, features, runId: 'improve' }
        await act({ kind: 'start', candidateId, runId: redraw.runId })
        const result = unwrap(await page.evaluate((args) => window.aixelStyles.redraw(args), redraw))
        expect(result.state).toBe('improved')
        await act({ kind: 'finish', candidateId, runId: redraw.runId, result })
        const edited = await act({ kind: 'decide', candidateId, runId: redraw.runId, take: true })
        const width = setup.kind === 'effect' ? 48 : 32
        const height = setup.kind === 'effect' ? 40 : 32
        expect((await read()).pixelizationDefaults).toEqual({ kind: setup.kind, width, height })
        const view = await preview()
        expect(view.sourceHash).toBe(edited.improved?.hash)
        expect(view.targetSize).toMatchObject({ kind: setup.kind, width, height })
        if (setup.kind === 'item') expect(view.targetSize.longSide).toBe(10)

        const draft = decodePng(dataBytes(view.preview))
        const box = view.fit!.result
        const x = box.x + Math.floor(box.width / 2)
        const y = box.y + Math.floor(box.height / 2)
        expect(pixelAt(draft, x, y)).toBe(mid)
        await ai.setPlan({ style: { pixelize: { cells: [{ x, y, after: light }] } } })
        const px = { ...request, features, runId: 'hands', source: 'improved' as const }
        unwrap(await page.evaluate((args) => window.aixelStyles.pixelize(args), px))
        const ready = (await read()).candidates[candidateId].pixelization.last
        if (ready?.state !== 'ready') throw new Error(JSON.stringify(ready))
        expect(ready.targetSize).toEqual(view.targetSize)
        expect(dataBytes(ready.source)).toEqual(improved)
        expect(dataBytes(ready.draft)).toEqual(dataBytes(view.preview))
        const resultBytes = dataBytes(ready.result)
        const painted = decodePng(resultBytes)
        expect(pixelAt(painted, x, y)).toBe(light)
        expect([painted.width, painted.height]).toEqual([width, height])
        expect(pixelAt(painted, 0, 0)).toBeNull()
        if (setup.kind === 'prop') expect(pixelAt(painted, x, height - 1)).toBe(mid)
        if (setup.kind === 'effect') expect(pixelAt(painted, box.x + box.width - 1, box.y)).toBe(light)
        const [featureCall, improveCall, ...pixelCalls] = await ai.styleCalls()
        expect([featureCall.kind, improveCall.kind]).toEqual(['features', 'redraw'])
        expect(pixelCalls).toHaveLength(1)
        const [call] = pixelCalls
        expect(call).toMatchObject({ kind: 'pixelize', tool: 'codex' })
        expect(call.prompt).toContain('시작 전에 읽고 지킬 규칙')
        expect(call.prompt).not.toMatch(/인체|키 \d+칸|발을 캔버스|{{/)
        if (setup.kind === 'effect') {
          expect(call.prompt).toContain('발광 중심과 주변 발광 띠')
          expect(call.prompt).toContain('디더링은 안 씁니다.')
          expect(call.prompt).toContain('경계 중간색은 안 씁니다.')
          expect(call.prompt).not.toMatch(/외곽선:|DOUBLE PIXEL/)
        } else {
          expect(call.prompt).toContain('DOUBLE PIXEL')
          expect(call.prompt).toContain('외곽선: 그대로')
        }

        const take = { kind: 'decide-pixelization', candidateId, runId: px.runId, take: true } as const
        if (setup.kind === 'prop') {
          const requestPath = join(asset.dir, 'kind-request.json')
          const savedRequest = await readJson(requestPath) as object
          await writeJsonAtomic(requestPath, { ...savedRequest, settings: { ...setup, prop: { ...setup.prop, view: 'top-down' } } })
          await expect(act(take)).rejects.toThrow('픽셀화 설정이 바뀌었습니다')
          await writeJsonAtomic(requestPath, savedRequest)
        }
        const taken = await act(take)
        expect(taken.pixelization.received?.resultHash).toBe(ready.resultHash)
        expect((await read()).confirmed).toEqual({})
        const pixel = await runPixel(page, target, dir, { candidateId, runId: px.runId })
        expect((await read()).confirmed).toEqual({ 1: { candidateId, runId: px.runId, src: ready.result, width, height } })
        const store = new StageStore<PixelDocument>(asset, '02-pixel')
        const saved = await store.readDraft()
        const layer = saved.document.layers[0]
        const grid = await layerGrid(saved.document, { blobs: asset.blobs }, layer, 'f1')
        expect(grid.cells[y * width + x]).toBe(light)
        expect(saved.document).toEqual(pixel.document)
        expect(layer.kind === 'pixel' && layer.cels.f1?.image?.hash).toBe(ready.resultHash)
        const refs = await writeRegionReferences(asset, '02-pixel', saved, [{ x, y }], dir)
        expect(refs).toHaveLength(setup.kind === 'prop' ? 1 : 2)
        if (setup.kind === 'item') {
          await act({ kind: 'use', candidateId, use: 'preview' })
          const confirmed = await page.evaluate(async (target) => {
            const opened = await window.aixelStages.openStage(target)
            if (!opened.ok || !opened.stage.draft) throw new Error('확정할 디자인 작업본이 없습니다.')
            return window.aixelStages.confirmStage(target, opened.stage.draft.documentHash)
          }, target)
          if (!confirmed.ok) throw new Error(confirmed.error)
          const designStore = new StageStore<PixelDocument>(asset, '01-design')
          expect(await designStore.listVersions()).toEqual([1, 2])
          expect((await designStore.readVersion(1)).kindPixelization?.runId).toBe(px.runId)
          expect((await designStore.readVersion(2)).kindPixelization).toBeUndefined()
          const fallback = await runPixelStage(await preparePixel(target), join(dir, 'game-size-preview'))
          const base = fallback.document.layers[0]
          expect(base.kind === 'pixel' && base.cels.f1?.image?.hash).not.toBe(ready.resultHash)
        }
        if (setup.kind === 'prop') {
          // The person has finished 손질 and runs 02 again before resizing from the confirmed 04.
          const touch = new StageStore<PixelDocument>(asset, '04-touch')
          await touch.createDraft(saved.document, 'human', { inputs: [], startedFrom: null })
          const finished = await touch.commitVersion('human')
          const pending = await preparePixel(target)
          const oldSize = await runPixelStage(pending, join(dir, 'pixel-rerun'))
          expect(oldSize.document).toMatchObject({ width: 32, height: 32 })
          const resized = await resizePropCanvas(target, { cols: 2, rows: 1, heightAllowance: 2 }, 'both', finished.documentHash, false)
          expect(resized).toMatchObject({ kind: 'done', to: { width: 32, height: 48 } })
          await expect(acceptPixelStage(pending, oldSize, 'stale-pixel')).rejects.toThrow('픽셀화 설정이 바뀌었습니다')
          expect(await store.readDraft()).toEqual(saved)
        }
        if (setup.kind === 'effect') {
          const confirmed = await page.evaluate(({ target, hash }) => window.aixelStages.confirmStage(target, hash), {
            target: { ...target, stageId: '02-pixel' }, hash: documentHash(saved.document)
          })
          if (!confirmed.ok) throw new Error(confirmed.error)
          const frames = await prepareStageRun({
            target: { ...target, stageId: '04-frames' }, seenDraftHash: null, task: { kind: 'stage' },
            worker: { type: 'cli', choice: { tool: 'codex', account: null, model: 'gpt-5.4', effort: 'medium' } }
          }, { pythonPath })
          const doc = frames.aiDraft?.from === 'document' ? frames.aiDraft.document : null
          expect(doc?.frames).toHaveLength(setup.effect.frameCount)
          const base = doc?.layers[0]
          expect(base?.kind === 'pixel' && base.cels.f1?.image?.hash).toBe(ready.resultHash)
        }
      } finally {
        await app.close()
      }
    } finally {
      await fixture.dispose()
    }
  })
}
