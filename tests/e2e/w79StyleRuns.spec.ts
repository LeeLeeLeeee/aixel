import { expect, test } from '@playwright/test'
import { readFile, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { readJson, writeJsonAtomic } from '../../src/core/fsx'
import { sha256 } from '../../src/core/hash'
import { registerBuiltinMethods } from '../../src/core/methods'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { createCharacter } from '../../src/core/stages'
import { readCandidates } from '../../src/core/stages/state'
import { readCandidateDesignStyle } from '../../src/core/stages/stylePrompts'
import { createStyleDraft, pinAssetStyle, publishStyleDraft, putStyleImages, saveStyle, withStyleLock } from '../../src/core/styles'
import type { AixelRunsApi, RunStartRequest } from '../../src/shared/runs'
import type { AixelStylesApi, StyleEdit, StyleReply } from '../../src/shared/styles'
import { prepareFakeAi, prepareTaskFixture } from './taskFixture'
import { button, launchTaskApp, openPage, workDir } from './w74Tasks'

declare global {
  interface Window {
    aixelStyles: AixelStylesApi
    aixelRuns: AixelRunsApi
  }
}

function unwrap<T>(reply: StyleReply<T>): T {
  if (!reply.ok) throw new Error(reply.error)
  return reply.value
}

const edit: StyleEdit = {
  name: '등불 먹선', description: '  등불에는 둥근 색면을 씁니다.\n',
  pixelization: { outline: { mode: 'one-color', color: '#14121a' }, dithering: 'shadow-edge', edgeMidtones: false },
  paletteRef: { paletteId: 'other-palette', version: 1 }, representativeImages: []
}
const pixelizationRule = /화풍 (그림|픽셀화) 규칙|디더링|경계 중간색|외곽선|#[\da-f]{6}|기준 캔버스|허용 팔레트|키 \d+(px|칸)/

const { description, pixelization } = edit
const inferred = { description, pixelization }

function gridPicture(scale: number): Buffer {
  const picture = blankImage(64 * scale, 64 * scale)
  const palette = ['#14121a', '#c0602e', '#ee9e68']
  for (let y = 8; y < 56; y++) {
    for (let x = 18 + y % 5; x < 46 - y % 5; x++) {
      for (let dy = 0; dy < scale; dy++) {
        for (let dx = 0; dx < scale; dx++) setPixel(picture, x * scale + dx, y * scale + dy, palette[(x + y) % palette.length])
      }
    }
  }
  return encodePng(picture)
}

test('mixed references and the saved edition feed the design, trial and redraw requests', async () => {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('W79 화풍 실행')
  try {
    const { library, userData } = fixture
    const { root } = library
    const dir = workDir(fixture)
    const ai = await prepareFakeAi(dir)
    const draft = await createStyleDraft(library)
    const colors = Array.from({ length: 6 }, (_, i) => `#14121${i}`)
    const references = await putStyleImages(library, draft, colors.map((color, i) => {
      const size = i % 2 === 0 ? 384 + i : 62 + i
      const image = blankImage(size, size)
      setPixel(image, Math.floor(size / 2), Math.floor(size / 2), color)
      return { bytes: encodePng(image), name: `본보기 ${i + 1}` }
    }))
    const input = { ...edit, representativeImages: references }
    const raw = join(dir, 'grid.png')
    const smooth = join(dir, 'smooth.png')
    const python = join(dir, 'python-wrapper')
    const pauseFit = join(dir, 'pause-fit')
    const fitStarted = join(dir, 'fit-started')
    await writeFile(python, `#!/bin/bash
if [[ "\${2##*/}" == stage.py && "\${3##*/}" == fit && -f "$W79_PAUSE_FIT" ]]; then
  printf '%s\\n' "$$" > "$W79_FIT_STARTED"
  exec sleep 30
fi
exec "$AIXEL_TEST_PYTHON" "$@"
`, { mode: 0o755 })
    await writeFile(raw, gridPicture(8))
    const smoothImage = blankImage(128, 128)
    for (let y = 16; y < 112; y++) {
      for (let x = 32; x < 96; x++) {
        const gray = (x + y).toString(16)
        setPixel(smoothImage, x, y, `#${gray}${gray}${gray}`)
      }
    }
    await writeFile(smooth, encodePng(smoothImage))
    await ai.setPlan({ style: { infer: { json: inferred }, test: { png: raw } } })
    const app = await launchTaskApp(userData, root, { ...ai.env, W79_PAUSE_FIT: pauseFit, W79_FIT_STARTED: fitStarted }, { pythonPath: python })
    try {
      const page = await openPage(app)
      const inference = { root, target: { draftId: draft.draftId }, images: references }
      expect(await page.evaluate((args) => window.aixelStyles.infer({ ...args, images: args.images.slice(0, 2) }), inference))
        .toEqual({ ok: false, error: expect.stringContaining('3장 이상') })
      expect(await page.evaluate((args) => window.aixelStyles.infer({ ...args, images: [args.images[0], args.images[1], args.images[0]] }), inference))
        .toEqual({ ok: false, error: expect.stringContaining('서로 다른 대표 그림') })
      expect(unwrap(await page.evaluate((args) => window.aixelStyles.infer(args), inference))).toEqual(inferred)
      const trial = { root, target: inference.target, subject: '종을 든 대장장이', version: null, edit: input }
      const result = unwrap(await page.evaluate((args) => window.aixelStyles.test(args), trial))
      expect(result).toMatchObject({ subject: trial.subject, image: { width: 512, height: 512 }, quickFit: { state: 'ready', image: { width: 64, height: 64 } } })
      expect(unwrap(await page.evaluate(({ root, target }) => window.aixelStyles.tests(root, target), trial)))
        .toContainEqual(result)
      const [inferCall, testCall] = await ai.styleCalls()
      expect(inferCall).toMatchObject({ kind: 'infer', prompt: expect.stringContaining('대표 그림 6장') })
      expect(inferCall.prompt).toContain('pixelization:')
      expect(inferCall.prompt).not.toMatch(/name:|drawing:|shadingSteps|paletteRef/)
      expect(inferCall.images.map((path) => basename(path, '.png'))).toEqual(references.map(({ hash }) => hash))
      expect(testCall).toMatchObject({ kind: 'test', prompt: expect.stringContaining(trial.subject), images: inferCall.images })
      expect(testCall.prompt).toContain('reference-style-sheet.png')
      expect(testCall.prompt).not.toContain(inferCall.images[5])
      expect(testCall.prompt).toContain(input.description.trim())
      expect(testCall.prompt).not.toMatch(pixelizationRule)

      const saved = await publishStyleDraft(library, draft.draftId, input)
      const { asset, defaults } = await createCharacter(root, { name: '기사', request: '종을 든 기사', gameId: null, partRig: 'biped', mannequin: true })
      const requestPath = join(asset.dir, 'character-request.json')
      const assetRequest = await readJson(requestPath) as Record<string, unknown>
      const first = await withStyleLock(library, async () => {
        const selection = await pinAssetStyle(asset, saved)
        await writeJsonAtomic(requestPath, { ...assetRequest, ...selection, defaults: { ...defaults, palette: ['#14121a', '#c0602e'] } })
        return selection
      })
      const target = { root, assetId: asset.meta.assetId, stageId: '01-design' }
      const ask: RunStartRequest = {
        target, task: { kind: 'stage', design: { count: 1 } }, seenDraftHash: null,
        worker: { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } }
      }
      await ai.setPlan({ style: { design: { png: raw } } })
      const started = await page.evaluate((args) => window.aixelRuns.startRun(args), ask)
      if (!started.ok) throw new Error(started.error)
      await expect.poll(async () => (await readCandidates(asset)).length, { timeout: 15_000 }).toBe(1)
      const [candidate] = await readCandidates(asset)
      expect(await readCandidateDesignStyle(asset, candidate)).toEqual({ mannequinReference: false, styleSnapshotId: first.styleSnapshotId })
      const [, , designCall] = await ai.styleCalls()
      expect(designCall).toMatchObject({ kind: 'design', prompt: expect.stringContaining('표준 자세') })
      expect(designCall.prompt).toContain(input.description.trim())
      expect(designCall.prompt).not.toMatch(pixelizationRule)
      expect(designCall.prompt).not.toMatch(/디더링은|mannequin\.png|other-palette/)
      expect(designCall.images.map((file) => basename(file))).toEqual(references.map((_, i) =>
        `reference-auto-${String(i + 1).padStart(3, '0')}-style-${i + 1}.png`))
      expect(await Promise.all(designCall.images.map(async (file) => decodePng(await readFile(file)).width)))
        .toEqual(references.map(({ width }) => width))
      expect(designCall.prompt).toContain('reference-style-sheet.png')
      expect(designCall.prompt).not.toContain(designCall.images[5])
      const sheet = decodePng(await readFile(join(dirname(designCall.images[0]), 'reference-style-sheet.png')))
      expect(colors.map((_, i) => pixelAt(sheet, (i % 3) * 512 + 256, Math.floor(i / 3) * 512 + 256))).toEqual(colors)

      const next = await saveStyle(library, saved.styleId, saved.version, { ...input, description: '새 판의 선은 가늘게 그립니다.' })
      await withStyleLock(library, async () => {
        const selection = await pinAssetStyle(asset, next)
        await writeJsonAtomic(requestPath, { ...await readJson(requestPath) as object, ...selection })
      })
      const feature = { name: '등불', note: '둥근 붉은 빛', box: { x: 20, y: 30, width: 10, height: 10 } }
      await ai.setPlan({ style: { features: { json: [feature] }, redraw: { png: raw } } })
      const selected = { ...target, candidateId: candidate.id }
      const features = unwrap(await page.evaluate((args) => window.aixelStyles.suggestFeatures(args), selected))
      expect(features).toEqual([{ id: 'feature-1', ...feature }])
      const redraw = { ...selected, features, runId: 'test-ready' }
      const ready = unwrap(await page.evaluate((args) => window.aixelStyles.redraw(args), redraw))
      expect(ready).toMatchObject({ state: 'ready', original: { width: 512, height: 512 }, fitted: defaults.canvas })
      if (ready.state !== 'ready') throw new Error('변환한 그림이 필요합니다.')
      const converted = decodePng(await asset.blobs.get(ready.fitted))
      const convertedColors = new Set<string>()
      for (let y = 0; y < converted.height; y++) {
        for (let x = 0; x < converted.width; x++) {
          const color = pixelAt(converted, x, y)
          if (color) convertedColors.add(color)
        }
      }
      expect(convertedColors).toEqual(new Set(['#14121a', '#c0602e']))
      const last = (await ai.styleCalls()).at(-1)!
      expect(last.images.map((path) => basename(path, '.png'))).toEqual(['design', ...references.map(({ hash }) => hash)])
      expect(last.prompt).toContain('reference-style-sheet.png')
      expect(last.prompt).toContain(last.images[0])
      expect(last.prompt).not.toContain(last.images[6])
      expect(last.prompt).toContain(input.description.trim())
      expect(last.prompt).not.toContain(next.description)
      expect(last.prompt).not.toMatch(pixelizationRule)
      expect(last.prompt).toContain('등불 (20, 30, 10×10): 둥근 붉은 빛')

      await ai.setPlan({ style: { redraw: { error: '그림 요청 실패' } } })
      expect(unwrap(await page.evaluate((args) => window.aixelStyles.redraw(args), { ...redraw, runId: 'test-error' })))
        .toMatchObject({ state: 'draw-failed', error: expect.stringContaining('그림 요청 실패') })
      await ai.setPlan({ style: { redraw: { png: smooth } } })
      const failed = unwrap(await page.evaluate((args) => window.aixelStyles.redraw(args), { ...redraw, runId: 'test-grid' }))
      expect(failed).toMatchObject({
        state: 'fit-failed', original: { width: 128, height: 128 },
        error: expect.stringMatching(/\[grid\].*픽셀 칸이 또렷한 그림을 다시 요청해 주세요/)
      })
      if (failed.state === 'fit-failed') {
        expect(await asset.blobs.get({ hash: failed.original.hash, ext: 'png' })).toEqual(await readFile(smooth))
      }

      await ai.setPlan({ style: { redraw: { png: raw, waitMs: 30_000 } } })
      const before = (await ai.styleCalls()).length
      const pending = { ...redraw, runId: 'test-cancel' }
      const drawing = page.evaluate((args) => window.aixelStyles.redraw(args), pending)
      await expect.poll(async () => (await ai.styleCalls()).length).toBe(before + 1)
      expect(await page.evaluate((args) => window.aixelStyles.cancelRedraw(args), pending)).toMatchObject({ ok: true })
      expect(unwrap(await drawing)).toEqual({ state: 'canceled' })

      const fitPng = join(dir, 'canceled-fit.png')
      const fitBytes = gridPicture(9)
      const fitBlob = { hash: sha256(fitBytes), ext: 'png' }
      await writeFile(fitPng, fitBytes)
      await writeFile(pauseFit, '')
      await ai.setPlan({ style: { redraw: { png: fitPng } } })
      const fitting = { ...redraw, runId: 'test-cancel-fit' }
      const fit = page.evaluate((args) => window.aixelStyles.redraw(args), fitting)
      await expect.poll(async () => Number(await readFile(fitStarted, 'utf8').catch(() => '0'))).toBeGreaterThan(0)
      const fitPid = Number(await readFile(fitStarted, 'utf8'))
      expect(await page.evaluate((args) => window.aixelStyles.cancelRedraw(args), fitting)).toMatchObject({ ok: true })
      expect(unwrap(await fit)).toEqual({ state: 'canceled' })
      await expect.poll(() => {
        try {
          process.kill(fitPid, 0)
          return false
        } catch (error) {
          return (error as NodeJS.ErrnoException).code === 'ESRCH'
        }
      }).toBe(true)
      await expect(asset.blobs.get(fitBlob)).rejects.toMatchObject({ code: 'ENOENT' })
      await rm(pauseFit)

      const legacy = await createCharacter(root, { name: '옛 기사', request: '종을 든 기사', gameId: null, partRig: 'biped', mannequin: true })
      const legacyTarget = { ...target, assetId: legacy.asset.meta.assetId }
      await ai.setPlan({ style: { design: { png: raw }, redraw: { png: raw } } })
      const legacyRun = await page.evaluate((args) => window.aixelRuns.startRun(args), { ...ask, target: legacyTarget })
      if (!legacyRun.ok) throw new Error(legacyRun.error)
      await expect.poll(async () => (await readCandidates(legacy.asset)).length).toBe(1)
      const [legacyCandidate] = await readCandidates(legacy.asset)
      const legacyRedraw = { ...legacyTarget, candidateId: legacyCandidate.id, features: [], runId: 'test-legacy' }
      expect(unwrap(await page.evaluate((args) => window.aixelStyles.redraw(args), legacyRedraw)))
        .toMatchObject({ state: 'ready', fitted: legacy.defaults.canvas })
      const legacyCall = (await ai.styleCalls()).at(-1)!
      expect(legacyCall.images.map((path) => basename(path))).toEqual(['design.png'])
      expect(legacyCall.prompt).not.toMatch(pixelizationRule)

      const single = await saveStyle(library, next.styleId, next.version, { ...input, representativeImages: references.slice(0, 1) })
      const legacyRequest = join(legacy.asset.dir, 'character-request.json')
      const profileReferences = await Promise.all(references.slice(0, 4).map(async (_, i) => ({
        name: `게임 참고 ${i + 1}`, blob: await legacy.asset.blobs.put(gridPicture(i + 1), 'png')
      })))
      await withStyleLock(library, async () => {
        const selection = await pinAssetStyle(legacy.asset, single)
        await writeJsonAtomic(legacyRequest, { ...await readJson(legacyRequest) as object, ...selection, references: profileReferences })
      })
      const trimmed = await page.evaluate((args) => window.aixelRuns.startRun(args), {
        ...ask, target: legacyTarget, task: { kind: 'stage', design: { count: 1, mannequinReference: true } }
      } satisfies RunStartRequest)
      if (!trimmed.ok) throw new Error(trimmed.error)
      await expect.poll(async () => (await readCandidates(legacy.asset)).length, { timeout: 15_000 }).toBe(2)
      const call = (await ai.styleCalls()).at(-1)!
      expect(call.images.map((path) => basename(path))).toEqual([
        'reference-1.png', 'reference-2.png', 'reference-3.png',
        expect.stringMatching(/-style-1\.png$/), expect.stringMatching(/-mannequin\.png$/)
      ])
      expect(call.prompt).toContain('게임 참고 3')
      expect(call.prompt).not.toContain('게임 참고 4')
      const log = await page.evaluate((runId) => window.aixelRuns.runLog(runId), trimmed.run.runId)
      const notice = '참고 그림 1장 뺌 · 도구 한도'
      expect(log?.lines).toContainEqual(expect.objectContaining({ text: notice }))
      expect(await readCandidateDesignStyle(legacy.asset, (await readCandidates(legacy.asset)).at(-1)!))
        .toMatchObject({ mannequinReference: true })
      await page.reload()
      await button(page, '옛 기사').click()
      await expect(page.locator('.redraw-status')).toContainText(notice)
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})

test('canceling one inference waits for its Codex process and workspace', async () => {
  const fixture = await prepareTaskFixture('W79 화풍 추론 중단')
  try {
    const { library, userData } = fixture
    const { root } = library
    const ai = await prepareFakeAi(workDir(fixture))
    const draft = await createStyleDraft(library)
    const images = await putStyleImages(library, draft, [16, 32, 64].map((size) => ({
      bytes: encodePng(blankImage(size, size)), name: `본보기 ${size}`
    })))
    const input = { root, target: { draftId: draft.draftId }, images }
    await ai.setPlan({ style: { infer: { json: inferred, waitMs: 30_000 } } })
    const app = await launchTaskApp(userData, root, ai.env)
    try {
      const page = await openPage(app)
      const infer = (runId: string) => page.evaluate((args) => window.aixelStyles.infer(args), { ...input, runId })
      const cancel = (runId: string) => page.evaluate((args) => window.aixelStyles.cancelInfer(args), { root, target: input.target, runId })
      const first = infer('first')
      await expect.poll(async () => (await ai.styleCalls()).length).toBe(1)
      const second = infer('second')
      await expect.poll(async () => (await ai.styleCalls()).length).toBe(2)
      const [firstCall, secondCall] = await ai.styleCalls()

      expect(await cancel('first')).toEqual({ ok: true, value: undefined })
      expect(() => process.kill(firstCall.pid, 0)).toThrow(/ESRCH/)
      await expect(stat(firstCall.cwd)).rejects.toMatchObject({ code: 'ENOENT' })
      expect(await first).toMatchObject({ ok: false, canceled: true })
      expect(await cancel('first')).toEqual({ ok: true, value: undefined })
      expect(process.kill(secondCall.pid, 0)).toBe(true)

      expect(await cancel('second')).toEqual({ ok: true, value: undefined })
      expect(await second).toMatchObject({ ok: false, canceled: true })
      await ai.setPlan({ style: { infer: { json: inferred } } })
      expect(unwrap(await infer('retry'))).toEqual(inferred)
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})
