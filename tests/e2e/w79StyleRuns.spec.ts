import { expect, test } from '@playwright/test'
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { readJson, writeJsonAtomic } from '../../src/core/fsx'
import { libraryPaths } from '../../src/core/library'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { StageStore } from '../../src/core/stage'
import { registerBuiltinMethods } from '../../src/core/methods'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { createCharacter } from '../../src/core/stages'
import { PIXEL, TOUCH } from '../../src/core/stages/character'
import { regionReference } from '../../src/core/stages/regionReference'
import { readCandidates } from '../../src/core/stages/state'
import { readCandidateDesignStyle } from '../../src/core/stages/stylePrompts'
import { createStyleDraft, pinAssetStyle, publishStyleDraft, putStyleImages, saveStyle, withStyleLock } from '../../src/core/styles'
import type { AixelRunsApi, RunStartRequest } from '../../src/shared/runs'
import type { AixelDesignRedrawApi, AixelStagesApi, DesignRedrawAction } from '../../src/shared/stages'
import type { AixelStylesApi, PixelizationRequest, StyleEdit, StyleReply } from '../../src/shared/styles'
import { prepareFakeAi, prepareTaskFixture } from './taskFixture'
import { button, launchTaskApp, openPage, workDir } from './w74Tasks'
import { requirePrereqs } from './prereqs'

requirePrereqs('python')

declare global {
  interface Window {
    aixelStyles: AixelStylesApi
    aixelRuns: AixelRunsApi
    aixelStages: AixelStagesApi
    aixelDesignRedraw: AixelDesignRedrawApi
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

test('saved style feeds image improvement, pixelization and the accepted pixel draft', async () => {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('W79 화풍 실행')
  try {
    const { library, userData } = fixture
    const { root } = library
    const dir = workDir(fixture)
    const ai = await prepareFakeAi(dir)
    const claudeAccount = join(dir, 'chosen-claude-account')
    await mkdir(claudeAccount)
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
if [[ "\${2##*/}" == picture_pixels.py && -f "$W79_PAUSE_FIT" ]]; then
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
    const app = await launchTaskApp(userData, root, { ...ai.env, W79_PAUSE_FIT: pauseFit, W79_FIT_STARTED: fitStarted }, {
      pythonPath: python, defaultTool: 'agy', runDefaults: { claude: { account: claudeAccount, model: 'sonnet' } }
    })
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
      expect(inferCall).toMatchObject({ kind: 'infer', effort: 'medium', prompt: expect.stringContaining('대표 그림 6장') })
      expect(inferCall.prompt).toContain('pixelization:')
      expect(inferCall.prompt).not.toMatch(/name:|drawing:|shadingSteps|paletteRef/)
      expect(inferCall.images.map((path) => basename(path, '.png'))).toEqual(references.map(({ hash }) => hash))
      expect(testCall).toMatchObject({ kind: 'test', effort: 'medium', prompt: expect.stringContaining(trial.subject), images: inferCall.images })
      expect(testCall.prompt).toContain('reference-style-sheet.png')
      expect(testCall.prompt).toContain('총 1장까지만')
      expect(testCall.prompt).not.toContain(inferCall.images[5])
      expect(testCall.prompt).toContain(input.description.trim())
      expect(testCall.prompt).not.toMatch(pixelizationRule)

      const generations = (type: string) => ['first', 'first', 'extra'].map(id => ({
        type, item: { type: 'tool_call', tool: 'image_generation', id }
      }))
      const excess = { holdMs: 30_000, codexEvents: generations('item.completed').map(event => ({ event })) }
      await ai.setPlan({ ...excess, savedOriginal: raw })
      const extraTest = unwrap(await page.evaluate((args) => window.aixelStyles.test(args), trial))
      expect(extraTest.image.hash).toBe(result.image.hash)
      expect(extraTest.generationNotice).toMatch(/요청 1장.*이미 2장을 생성.*비용/)
      expect(unwrap(await page.evaluate(({ root, target }) => window.aixelStyles.tests(root, target), trial)))
        .toContainEqual(extraTest)
      await ai.setPlan({ ...excess, generatedOriginal: raw })
      const uncopied = unwrap(await page.evaluate((args) => window.aixelStyles.test(args), trial))
      expect(uncopied.image.hash).toBe(result.image.hash)
      expect(uncopied.generationNotice).toMatch(/요청 1장.*이미 2장을 생성.*비용/)
      await ai.setPlan(excess)
      expect(await page.evaluate((args) => window.aixelStyles.test(args), trial))
        .toMatchObject({ ok: false, error: expect.stringMatching(/PNG.*이미 2장을 생성.*비용/) })

      await ai.setPlan({ savedOriginal: raw, holdMs: 20_000, codexEvents: [
        { event: { type: 'error', message: 'Flex capacity unavailable.' } }
      ] })
      const failedTrial = await page.evaluate((args) => window.aixelStyles.test(args), trial)
      const recovered = join(libraryPaths.styles(root), '.failed-draws')
      const [recoveredPng] = await readdir(recovered)
      const recoveredPath = join(recovered, recoveredPng)
      expect(failedTrial).toMatchObject({ ok: false, error: expect.stringContaining(`모델 용량 부족 · 그린 PNG를 ${recoveredPath}에 보관했습니다.`) })
      expect(await readFile(recoveredPath)).toEqual(await readFile(raw))

      await ai.setPlan({ ...excess, generatedOriginal: raw, generatedSecond: smooth })
      const ambiguous = await page.evaluate((args) => window.aixelStyles.test(args), trial)
      expect(ambiguous).toMatchObject({ ok: false, error: expect.stringMatching(/원본 2장.*다시 요청.*직접.*비용/) })
      const bundle = (await readdir(recovered, { withFileTypes: true })).find(entry => entry.isDirectory())!
      const folder = join(recovered, bundle.name)
      expect(ambiguous).toMatchObject({ error: expect.stringContaining(folder) })
      expect(await readFile(join(folder, 'original-1.png'))).toEqual(await readFile(raw))
      expect(await readFile(join(folder, 'original-2.png'))).toEqual(await readFile(smooth))

      const clear = join(dir, 'transparent.png')
      await writeFile(clear, encodePng(blankImage(1, 1)))
      await ai.setPlan({ ...excess, generatedOriginal: clear })
      const transparent = await page.evaluate((args) => window.aixelStyles.test(args), trial)
      const extra = (await readdir(recovered)).find(name => name !== recoveredPng && name !== bundle.name)!
      expect(transparent).toMatchObject({ ok: false, error: expect.stringMatching(/투명.*원본 1장.*비용/) })
      expect(transparent).toMatchObject({ error: expect.stringContaining(join(recovered, extra)) })
      expect(await readFile(join(recovered, extra, 'original-1.png'))).toEqual(await readFile(clear))

      await ai.setPlan({ ...excess, generatedOriginal: smooth, generatedSecond: raw, savedOriginal: raw })
      const filled = unwrap(await page.evaluate((args) => window.aixelStyles.test(args), trial))
      expect(filled.image.hash).toBe(result.image.hash)
      expect(filled.generationNotice).toMatch(/비용.*원본 2장 보존.*보관 위치/)
      const kept = filled.generationNotice!.split('보관 위치 ')[1]
      expect(await readFile(join(kept, 'original-1.png'))).toEqual(await readFile(smooth))
      expect(await readFile(join(kept, 'original-2.png'))).toEqual(await readFile(raw))

      const saved = await publishStyleDraft(library, draft.draftId, input, draft.revision)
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
      await ai.setPlan({ waitBeforeOutputMs: 4000, style: { design: { png: raw } } })
      const started = await page.evaluate((args) => window.aixelRuns.startRun(args), ask)
      if (!started.ok) throw new Error(started.error)
      await page.locator('.top-runs').getByRole('button').click()
      await expect(page.getByRole('list', { name: '도는 실행' })).toContainText('Codex · 깊이 medium')
      await expect.poll(async () => (await readCandidates(asset)).length, { timeout: 15_000 }).toBe(1)
      const [candidate] = await readCandidates(asset)
      expect(await readCandidateDesignStyle(asset, candidate)).toEqual({ mannequinReference: false, styleSnapshotId: first.styleSnapshotId })
      const [, , designCall] = await ai.styleCalls()
      expect(designCall).toMatchObject({ kind: 'design', effort: 'medium', prompt: expect.stringContaining('표준 자세') })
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
      const { features, warnings } = unwrap(await page.evaluate((args) => window.aixelStyles.suggestFeatures(args), selected))
      expect(warnings).toEqual([])
      expect(features).toEqual([{ id: 'feature-1', ...feature }])
      const redraw = { ...selected, features, runId: 'test-ready' }
      const improved = unwrap(await page.evaluate((args) => window.aixelStyles.redraw(args), redraw))
      expect(improved).toMatchObject({ state: 'improved', original: { width: 512, height: 512 } })
      const [featureCall, last] = (await ai.styleCalls()).slice(-2)
      expect(featureCall).toMatchObject({ kind: 'features', effort: 'medium' })
      expect(last).toMatchObject({ kind: 'redraw', effort: 'medium' })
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
      await ai.setPlan({ savedOriginal: smooth, holdMs: 30_000, codexEvents: generations('item.started').map(event => ({ event })) })
      const request = { ...redraw, runId: 'test-improved' }
      const choose = async (action: DesignRedrawAction) => {
        const response = await page.evaluate(({ target, action }) => window.aixelDesignRedraw.act(target, action), { target, action })
        if (!response.ok) throw new Error(response.error)
        return response.view.candidates[candidate.id]
      }
      const read = async () => {
        const response = await page.evaluate((target) => window.aixelDesignRedraw.read(target), target)
        if (!response.ok) throw new Error(response.error)
        expect(response.view.pixelizationDefaults).toEqual({ ...defaults.canvas, characterHeight: defaults.characterHeight })
        return response.view.candidates[candidate.id]
      }
      const runPixelization = (request: PixelizationRequest) => page.evaluate((args) => window.aixelStyles.pixelize(args), request)
      const decodeUrl = (src: string) => decodePng(Buffer.from(src.split(',')[1], 'base64'))
      const checkPixels = (src: string, width: number, height: number, key: number) => {
        const image = decodeUrl(src)
        expect([image.width, image.height]).toEqual([width, height])
        const colors = new Set<string>()
        const rows = new Set<number>()
        let touchesBorder = false
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) {
            const color = pixelAt(image, x, y)
            if (color === null) continue
            if (x === 0 || x === width - 1 || y === 0 || y === height - 1) touchesBorder = true
            colors.add(color)
            rows.add(y)
          }
        }
        expect(Math.max(...rows) - Math.min(...rows) + 1).toBe(key)
        expect(Math.max(...rows)).toBe(height - 2)
        expect(touchesBorder).toBe(false)
        expect([...colors].filter((color) => !['#14121a', '#c0602e'].includes(color))).toEqual([])
        return image
      }

      await choose({ kind: 'start', candidateId: candidate.id, runId: request.runId })
      const smoothImproved = unwrap(await page.evaluate((args) => window.aixelStyles.redraw(args), request))
      expect(smoothImproved).toMatchObject({ state: 'improved', original: { width: 128, height: 128 } })
      if (smoothImproved.state !== 'improved') throw new Error('개선한 시안을 읽을 수 없습니다.')
      await choose({ kind: 'finish', candidateId: candidate.id, runId: request.runId, result: smoothImproved })
      expect((await read()).last).toMatchObject({ state: 'improved', generationNotice: expect.stringMatching(/요청 1장.*비용.*미확인/) })
      const taken = await choose({ kind: 'decide', candidateId: candidate.id, runId: request.runId, take: true })
      expect(taken.improved?.runId).toBe(request.runId)
      expect(taken.use).toBe('preview')

      const px: PixelizationRequest = { ...redraw, runId: 'test-pixelize', source: 'improved', targetSize: { width: 64, height: 64, characterHeight: 48 } }
      await ai.setPlan({ continueCodexRun: true, style: { pixelize: { cells: [{ x: 13, y: 31, after: '#c0602e' }] } }, codexEvents: [
        { event: { type: 'error', message: 'Reconnecting... waiting for network' } },
        { event: { type: 'item.completed', item: { type: 'file_change', status: 'completed', changes: [] } } }
      ] })
      unwrap(await runPixelization(px))
      const pixelized = (await read()).pixelization.last
      if (pixelized?.state !== 'ready') throw new Error(JSON.stringify(pixelized))
      expect(Buffer.from(pixelized.source.split(',')[1], 'base64')).toEqual(await readFile(smooth))
      expect(pixelAt(checkPixels(pixelized.draft!, 64, 64, 48), 13, 31)).toBeNull()
      expect(pixelAt(checkPixels(pixelized.result, 64, 64, 48), 13, 31)).toBeNull()
      const pxCall = (await ai.styleCalls()).at(-1)!
      expect(pxCall).toMatchObject({ kind: 'pixelize', tool: 'claude', model: 'sonnet', effort: 'high' })
      expect(pxCall.prompt).toContain('외곽선: 한 색 (#14121a)')
      expect(pxCall.prompt).toContain('디더링은 그림자 경계에만')
      expect(pxCall.prompt).toContain('경계 중간색은 안 씁니다.')
      expect(pxCall.prompt).toContain('둥근 붉은 빛')
      expect(pxCall.prompt).not.toMatch(/20, 30|10×10|이웃 조각|벽 조각/)
      expect(pxCall.prompt).toContain('팔레트 #14121a, #c0602e')
      expect(pxCall.prompt.match(/^\d\. (?:실루엣|큰 면|손|얼굴|마무리)\./gm)).toEqual([
        '1. 실루엣.', '2. 큰 면.', '3. 손.', '4. 얼굴.', '5. 마무리.'
      ])
      expect(pxCall.prompt).toContain('흐리거나 잘못된 곳만 고치고')
      expect(pxCall.prompt).not.toMatch(/가림점 바로 앞|같은 역할을 하는 안쪽 선 두 줄|역할을 찾을 수 없는 점|해당 수정만 되돌리세요/)
      expect(pxCall.prompt).toContain('끝 행−첫 행+1=48')
      expect(pxCall.prompt).not.toMatch(/https?:|\.\.\/|{{/)
      // The saved request is the Codex form: its first paragraph is the run notice, which Claude gets separately.
      const savedRequest = (await readFile('tests/fixtures/w99-pixelization/character.txt', 'utf8')).trimEnd()
      expect(pxCall.prompt).toContain(savedRequest.slice(savedRequest.indexOf('\n\n') + 2))
      const received = await choose({ kind: 'decide-pixelization', candidateId: candidate.id, runId: px.runId, take: true })
      expect(received.pixelization.received?.resultHash).toBe(pixelized.resultHash)
      expect(received.use).toBe('redraw')
      expect((await choose({ kind: 'use', candidateId: candidate.id, use: 'preview' })).use).toBe('preview')
      expect((await choose({ kind: 'use', candidateId: candidate.id, use: 'redraw' })).use).toBe('redraw')
      expect((await read()).use).toBe('redraw')

      await ai.setPlan({ expectedModel: 'sonnet', expectedAccount: claudeAccount, style: { pixelize: {} }, pictureEvents: generations('item.completed') })
      const fromDesign = { ...px, runId: 'test-original', source: 'design', tool: 'claude', targetSize: { width: 72, height: 70, characterHeight: 46 } } as const
      unwrap(await runPixelization(fromDesign))
      const original = (await read()).pixelization.last
      if (original?.state !== 'ready') throw new Error(JSON.stringify(original))
      expect(original.generationNotice).toMatch(/요청 1장.*이미 2장을 생성.*비용/)
      expect(checkPixels(original.draft!, 72, 70, 46)).toEqual(checkPixels(original.result, 72, 70, 46))
      expect(Buffer.from(original.source.split(',')[1], 'base64')).toEqual(await readFile(raw))
      expect((await ai.styleCalls()).at(-2)).toMatchObject({ kind: 'locate', tool: 'claude' })
      const claudeCall = (await ai.styleCalls()).at(-1)!
      expect(claudeCall).toMatchObject({ kind: 'pixelize', tool: 'claude', model: 'sonnet', effort: 'high' })
      const adjusted = claudeCall.prompt
      expect(adjusted).toContain('외곽선: 한 색 (#14121a)')
      expect(adjusted).toContain('흐리거나 잘못된 곳만 고치고')
      expect(adjusted).toContain('이번 작업의 목표는 72×70 캔버스에 키 46칸')
      expect(adjusted).toContain('끝 행−첫 행+1=46')
      expect(adjusted).not.toMatch(/64×64|키 48칸|\+1=48|{{/)
      unwrap(await runPixelization({ ...fromDesign, runId: 'test-repeat', draftMethod: 'dominant' }))
      expect((await read()).pixelization.last).toMatchObject({ state: 'ready', draftMethod: 'dominant' })
      expect((await read()).pixelization.last?.generationNotice).toBeUndefined()
      expect((await ai.styleCalls()).filter((call) => String(call.kind) === 'picture')).toHaveLength(1)

      await ai.setPlan({ style: { pixelize: { cells: [{ x: 0, y: 0, after: '#14121a' }] } } })
      unwrap(await runPixelization({ ...px, runId: 'test-invalid' }))
      const rejected = (await read()).pixelization
      expect(rejected.last).toMatchObject({ state: 'ready', warnings: expect.arrayContaining([expect.stringContaining('1칸을 되돌렸습니다')]) })
      expect(rejected.received?.runId).toBe(px.runId)
      const aiPath = join(asset.dir, 'stages', TOUCH, 'ai')
      await expect(stat(aiPath)).rejects.toMatchObject({ code: 'ENOENT' })

      await ai.setPlan({ style: { pixelize: { waitMs: 30_000 } } })
      const pixelCallCount = (await ai.styleCalls()).length
      const paused = { ...px, runId: 'test-cancel-pixels' }
      const pixelTask = runPixelization(paused)
      await expect.poll(async () => (await ai.styleCalls()).slice(pixelCallCount).map((call) => call.kind)).toEqual(['locate', 'pixelize'])
      await expect(stat(aiPath)).resolves.toBeDefined()
      expect((await read()).pixelization.running).toMatchObject({ runId: paused.runId, phase: 'ai', tool: 'claude' })
      expect(await runPixelization({ ...paused, runId: 'test-overlap' })).toMatchObject({ ok: false, error: expect.stringContaining('진행 중') })
      expect(await page.evaluate((args) => window.aixelStyles.cancelPixelize(args), paused)).toMatchObject({ ok: true })
      unwrap(await pixelTask)
      expect((await read()).pixelization.last).toMatchObject({ state: 'canceled', runId: paused.runId })
      await expect(stat(aiPath)).rejects.toMatchObject({ code: 'ENOENT' })

      await ai.setPlan({ style: { redraw: { png: raw, waitMs: 30_000 } } })
      const before = (await ai.styleCalls()).length
      const pending = { ...redraw, runId: 'test-cancel' }
      const drawing = page.evaluate((args) => window.aixelStyles.redraw(args), pending)
      await expect.poll(async () => (await ai.styleCalls()).length).toBe(before + 1)
      expect(await page.evaluate((args) => window.aixelStyles.cancelRedraw(args), pending)).toMatchObject({ ok: true })
      expect(unwrap(await drawing)).toEqual({ state: 'canceled' })

      await writeFile(pauseFit, '')
      const fitting = { ...px, runId: 'test-cancel-fit' }
      const fit = runPixelization(fitting)
      await expect.poll(async () => Number(await readFile(fitStarted, 'utf8').catch(() => '0'))).toBeGreaterThan(0)
      const fitPid = Number(await readFile(fitStarted, 'utf8'))
      expect((await read()).pixelization.running).toMatchObject({ runId: fitting.runId, phase: 'draft' })
      expect(await page.evaluate((args) => window.aixelStyles.cancelPixelize(args), fitting)).toMatchObject({ ok: true })
      unwrap(await fit)
      expect((await read()).pixelization.last).toMatchObject({ state: 'canceled', runId: fitting.runId })
      await expect.poll(() => {
        try {
          process.kill(fitPid, 0)
          return false
        } catch (error) {
          return (error as NodeJS.ErrnoException).code === 'ESRCH'
        }
      }).toBe(true)
      await rm(pauseFit)

      const task = { root, assetId: asset.meta.assetId, taskId: 'design' } as const
      const confirmed = await page.evaluate(async ({ target, task, candidateId, redrawRunId }) => {
        const picked = await window.aixelStages.pickCandidate(target, candidateId)
        if (!picked.ok) throw new Error(picked.error)
        const view = await window.aixelStages.readCharacterTasks(task)
        if (!view.ok) throw new Error(view.error)
        const confirmHash = view.view.tasks.find(({ id }) => id === 'design')?.confirmHash
        if (!confirmHash) throw new Error('확정할 시안을 읽을 수 없습니다.')
        return window.aixelStages.confirmTask(task, { confirmHash, redrawRunId })
      }, { target, task, candidateId: candidate.id, redrawRunId: px.runId })
      expect(confirmed).toMatchObject({ ok: true })
      const handed = await new StageStore<PixelDocument>(asset, PIXEL).readDraft()
      expect(handed.document).toMatchObject({ width: 64, height: 64, palette: ['#14121a', '#c0602e'],
        layers: [{ cels: { f1: { image: { hash: pixelized.resultHash } } } }] })
      expect(await regionReference(asset, PIXEL, handed)).toMatchObject({
        kind: 'improved', image: { hash: smoothImproved.original.hash },
        fit: { sourceHash: smoothImproved.original.hash, width: 64, height: 64,
          source: { height: expect.any(Number) }, result: { height: 48 } }
      })

      const changed = await choose({ kind: 'features', candidateId: candidate.id, removed: [],
        features: [{ id: 'eye', name: '눈', note: '', box: { x: .3, y: .4, width: .1, height: .1 } }] })
      expect.soft(changed.pixelization.received).toBeNull()
      expect.soft(changed.use).toBe('preview')
      expect.soft(changed.pixelization.previous?.runId).toBe(px.runId)
      const legacy = await createCharacter(root, { name: '옛 기사', request: '종을 든 기사', gameId: null, partRig: 'biped', mannequin: true })
      const legacyTarget = { ...target, assetId: legacy.asset.meta.assetId }
      await ai.setPlan({ style: { design: { png: raw }, redraw: { png: raw } } })
      const legacyRun = await page.evaluate((args) => window.aixelRuns.startRun(args), { ...ask, target: legacyTarget })
      if (!legacyRun.ok) throw new Error(legacyRun.error)
      await expect.poll(async () => (await readCandidates(legacy.asset)).length).toBe(1)
      expect((await ai.styleCalls()).at(-1)?.effort).toBe('medium')
      const [legacyCandidate] = await readCandidates(legacy.asset)
      const legacyRedraw = { ...legacyTarget, candidateId: legacyCandidate.id, features: [], runId: 'test-legacy' }
      expect(unwrap(await page.evaluate((args) => window.aixelStyles.redraw(args), legacyRedraw)))
        .toMatchObject({ state: 'improved', original: { width: 512, height: 512 } })
      const legacyCall = (await ai.styleCalls()).at(-1)!
      expect(legacyCall.images.map((path) => basename(path))).toEqual(['design.png'])
      expect(legacyCall.prompt).not.toMatch(pixelizationRule)

      const single = await saveStyle(library, next.styleId, next.version, {
        ...input, representativeImages: references.slice(0, 1), pixelization: { ...input.pixelization, outline: { mode: 'none' } }
      })
      const legacyRequest = join(legacy.asset.dir, 'character-request.json')
      const profileReferences = await Promise.all(references.slice(0, 4).map(async (_, i) => ({
        name: `게임 참고 ${i + 1}`, blob: await legacy.asset.blobs.put(gridPicture(i + 1), 'png')
      })))
      await withStyleLock(library, async () => {
        const selection = await pinAssetStyle(legacy.asset, single)
        await writeJsonAtomic(legacyRequest, {
          ...await readJson(legacyRequest) as object, ...selection, references: profileReferences,
          defaults: { ...legacy.defaults, palette: ['#14121a', '#c0602e'] }
        })
      })
      const trimmed = await page.evaluate((args) => window.aixelRuns.startRun(args), {
        ...ask, target: legacyTarget, task: { kind: 'stage', design: { count: 1, mannequinReference: true } },
        worker: { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: 'high' } }
      } satisfies RunStartRequest)
      if (!trimmed.ok) throw new Error(trimmed.error)
      await expect.poll(async () => (await readCandidates(legacy.asset)).length, { timeout: 15_000 }).toBe(2)
      const call = (await ai.styleCalls()).at(-1)!
      expect(call.effort).toBe('high')
      expect(call.images.map((path) => basename(path))).toEqual([
        'reference-1.png', 'reference-2.png', 'reference-3.png',
        expect.stringMatching(/-style-1\.png$/), expect.stringMatching(/-mannequin\.png$/)
      ])
      expect(call.prompt).toContain('게임 참고 3')
      expect(call.prompt).not.toContain('게임 참고 4')
      const log = await page.evaluate((runId) => window.aixelRuns.runLog(runId), trimmed.run.runId)
      const notice = '참고 그림 1장 뺌 · 도구 한도'
      expect(log?.lines).toContainEqual(expect.objectContaining({ text: notice }))
      const noOutline = (await readCandidates(legacy.asset)).at(-1)!
      expect(await readCandidateDesignStyle(legacy.asset, noOutline)).toMatchObject({ mannequinReference: true })
      await ai.setPlan({ expectedModel: 'gemini-4-neon-high', style: { pixelize: {} } })
      unwrap(await runPixelization({ ...legacyTarget, candidateId: noOutline.id, features: [], runId: 'test-no-outline', source: 'design',
        tool: 'agy', targetSize: { width: 64, height: 64, characterHeight: 48 } }))
      expect((await ai.styleCalls()).at(-2)).toMatchObject({ kind: 'locate', tool: 'agy' })
      const agyCall = (await ai.styleCalls()).at(-1)!
      expect(agyCall).toMatchObject({ kind: 'pixelize', tool: 'agy', model: 'gemini-4-neon-high', timeout: '600s' })
      expect(agyCall.effort).toBeUndefined()
      const noOutlinePrompt = agyCall.prompt
      expect(noOutlinePrompt).toContain('이번 작업의 목표는 64×64 캔버스에 키 48칸')
      const noOutlineView = await page.evaluate((args) => window.aixelDesignRedraw.read(args), legacyTarget)
      if (!noOutlineView.ok) throw new Error(noOutlineView.error)
      const agyResult = noOutlineView.view.candidates[noOutline.id].pixelization.last
      if (agyResult?.state !== 'ready') throw new Error(JSON.stringify(agyResult))
      checkPixels(agyResult.result, 64, 64, 48)
      expect(noOutlinePrompt).toContain('외곽선: 없음. 외곽선을 새로 두르지 말고 초안에 생긴 테두리 선도 바깥 면의 색으로 바꿉니다.')
      expect(noOutlinePrompt).toContain('안쪽 선은 겹치는 곳에만 남기세요.')
      await page.reload()
      await button(page, '옛 기사').click()
      await expect(page.locator('.ws-note')).toContainText(notice)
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
