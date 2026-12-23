import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { applyLayerPicture, drawLayerPictures, layerPng, layerPictureReference, type LayerPictureOptions } from '../../src/core/ai/layerPictures'
import { BlobStore } from '../../src/core/blobs'
import { blankImage, encodePng, pixelAt, setPixel, type Rgba } from '../../src/core/png'
import type { LayerPictureRequest } from '../../src/shared/layered/pictureRequests'
import type { LayeredDoc } from '../../src/shared/layered/types'
import { DARK, RED, tempDir } from './helpers'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

const doc: LayeredDoc = {
  version: 1, canvas: { width: 8, height: 6 },
  layers: [
    { id: 'spray', name: '물보라', x: 2, y: 1, speed: 1, phaseMs: 0, blend: 'normal', prompt: '물방울',
      body: { kind: 'frames', width: 4, height: 3, cuts: [] } },
    { id: 'stream', name: '물줄기', x: 1, y: 0, speed: 1, phaseMs: 0, blend: 'normal', prompt: '흐르는 물',
      body: { kind: 'scroll', width: 4, height: 3, pattern: null, mask: null, patternWidth: 2, patternHeight: 3, direction: 'down', pxPerSec: 8 } }
  ]
}
const frames: LayerPictureRequest = { layerId: 'spray', part: 'picture', prompt: '여섯 장의 물보라', count: 6 }
const bytes = (image: Rgba): Buffer => encodePng(image)
const url = (image: Rgba): string => `data:image/png;base64,${bytes(image).toString('base64')}`
const dot = (width: number, height: number, x: number, y: number, color = RED): Rgba => {
  const image = blankImage(width, height)
  setPixel(image, x, y, color)
  return image
}
const full = (width: number, height: number, color = RED): Rgba => {
  const image = blankImage(width, height)
  for (let i = 0; i < width * height; i++) setPixel(image, i % width, Math.floor(i / width), color)
  return image
}

/** Draws as the AI would: `answer` leaves its cuts, and what the app says of them and gave it comes back. */
async function draw(request: LayerPictureRequest, answer: Rgba[], more: Partial<LayerPictureOptions> = {}, document = doc) {
  const root = await tempDir()
  let seen = { prompt: '', files: [] as string[], wrong: null as string | null }
  const result = await drawLayerPictures(root, document, bytes(dot(document.canvas.width, document.canvas.height, 1, 5, DARK)), [DARK, RED], request, {
    resourceRoot: process.cwd(), pythonPath: process.env.AIXEL_TEST_PYTHON ?? 'python3',
    worker: { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } },
    async draw(folder, run) {
      await mkdir(join(folder, 'out'))
      await Promise.all(answer.map((image, i) => writeFile(join(folder, `out/cut-${i + 1}.png`), bytes(image))))
      seen = { prompt: run.prompt, files: (await readdir(folder)).filter((name) => name.endsWith('.png')).sort(), wrong: await run.followUp() }
    }, ...more
  })
  expect(seen.prompt).not.toMatch(/undefined|\{\{/)
  expect(await readdir(root)).toEqual([])
  return { ...seen, result }
}

it('새 레이어는 놓일 자리만 보고 컷마다 레이어의 격자에 그린다', async () => {
  const cuts = Array.from({ length: 6 }, (_, i) => dot(4, 3, i % 4, 1))
  const { prompt, files, wrong, result } = await draw(frames, cuts)
  expect(prompt).toContain('아래 요청의 그림을 게임과 같은 4×3 격자에')
  expect(prompt).toContain('소품 캔버스는 8×6칸')
  expect(prompt).toContain('캔버스의 (2, 1)부터 4×3칸')
  expect(prompt).toContain('out/cut-6.png · 6번 컷: 한계 x 0~3, y 0~2')
  expect(prompt).toContain('마지막 컷 다음에 1번 컷이 다시 나옵니다')
  expect(files).toEqual(['base.png', ...cuts.map((_, i) => `pose-${i + 1}.png`), 'scene.png'])
  expect(wrong).toBeNull()
  expect(result).toMatchObject({ problems: [], candidates: [{ number: 1 }] })
  expect(result.candidates).toHaveLength(1)
  for (const [i, png] of result.candidates[0].cuts.entries()) {
    const { image } = layerPng(png, 4, 3)
    expect([pixelAt(image, i % 4, 1), pixelAt(image, i % 4, 0)]).toEqual([RED, null])
  }
  const blobs = new BlobStore(join(await tempDir(), 'blobs'))
  const chosen = await applyLayerPicture(doc, [DARK, RED], blobs, 'spray', { part: 'picture', cuts: result.candidates[0].cuts, x: -1, y: 3, prompt: frames.prompt })
  expect(chosen.layers[0]).toMatchObject({ x: -1, y: 3, prompt: frames.prompt, body: { cuts: expect.objectContaining({ length: 6 }) } })
})

it('지금 그림이나 고른 후보가 있으면 그것을 기준 그림으로 준다', async () => {
  const redraw = await draw({ ...frames, count: 1 }, [dot(4, 3, 1, 1)], { layerReference: bytes(dot(4, 3, 0, 0)) })
  expect(redraw.prompt).toContain('base.png: 이 레이어의 지금 그림')
  expect(redraw.files).toEqual(['base-big.png', 'base.png', 'pose-1.png', 'scene.png'])
  const refined = await draw({ ...frames, count: 2, source: [url(dot(4, 3, 0, 0)), url(dot(4, 3, 1, 0))] }, [dot(4, 3, 1, 1), dot(4, 3, 2, 1)])
  expect(refined.prompt).toContain('base.png: 사람이 고른 후보')
  expect(refined.files).toContain('drawn-2.png')
})

it('무늬는 빈칸 없이 채우고, 보일 자리는 흰색만 쓰게 한다', async () => {
  const pattern = { layerId: 'stream', part: 'pattern' as const, count: 1, prompt: '물결' }
  const holed = await draw(pattern, [dot(2, 3, 0, 0)])
  expect(holed.prompt).toContain('게임에서 아래로 밀립니다')
  expect(holed.prompt).toContain('네 변이 이어져야 합니다')
  expect(holed.wrong).toContain('무늬에 빈칸 5개')
  expect((await draw(pattern, [full(2, 3)])).wrong).toBeNull()
  const mask = { layerId: 'stream', part: 'mask' as const, count: 1, prompt: '물길' }
  expect((await draw(mask, [full(4, 3)])).wrong).toContain('등록 밖 색 12칸')
  const { wrong, result } = await draw(mask, [dot(4, 3, 1, 0, '#ffffff')])
  expect(wrong).toBeNull()
  expect(Array.from({ length: 4 }, (_, x) => pixelAt(layerPng(result.candidates[0].cuts[0], 4, 3).image, x, 0))).toEqual([null, '#ffffff', null, null])
})

it('이펙트의 빈 캔버스는 바탕으로 부르지 않고 붙는 기준점과 한 번 나는 것을 알린다', async () => {
  const once = { ...doc.layers[0], play: { lasts: 'once' as const, delayMs: 0, follow: 'world' as const, behind: false } }
  const { prompt } = await draw({ ...frames, count: 2 }, [dot(4, 3, 1, 1), dot(4, 3, 2, 1)], {}, { ...doc, layers: [once], anchor: { x: 4, y: 5 } })
  expect(prompt).toContain('한 번 나오고 사라집니다')
  expect(prompt).toContain('이펙트 캔버스는 8×6칸')
  expect(prompt).toContain('(4, 5)이 캐릭터에 붙는 기준점')
})

it('취소하면 그리던 폴더를 지우고 그림을 읽지 않는다', async () => {
  const root = await tempDir()
  const abort = new AbortController()
  await expect(drawLayerPictures(root, doc, bytes(dot(8, 6, 1, 1)), [RED], frames, {
    resourceRoot: process.cwd(), pythonPath: '/missing-python', signal: abort.signal,
    worker: { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } },
    async draw() { abort.abort(new Error('그림 요청을 취소했습니다.')) }
  })).rejects.toThrow('그림 요청을 취소했습니다.')
  expect(await readdir(root)).toEqual([])
})

it('고른 컷을 참고 그림으로 쓰고 그 컷의 그림만 바꿉니다', async () => {
  const root = await tempDir()
  const blobs = new BlobStore(join(root, 'blobs'))
  const image = blankImage(4, 3)
  const { hash } = await blobs.put(encodePng(image), 'png')
  const cut = { image: { hash, ext: 'png' as const }, durationMs: 90 }
  const layer = { ...doc.layers[0], body: { kind: 'frames' as const, width: 4, height: 3, cuts: [cut, { ...cut, durationMs: 120 }] } }
  const current = { ...doc, layers: [layer] }
  const request = { ...frames, cutId: 'cut-2', count: 1 }
  expect(layerPictureReference(layer, request.part, request.cutId)).toEqual(cut.image)
  expect((await draw(request, [dot(4, 3, 0, 0)], {}, current)).prompt).toContain('물보라의 2번 컷')
  setPixel(image, 0, 0, RED)
  const next = await applyLayerPicture(current, [RED], blobs, 'spray', {
    part: 'picture', cutId: 'cut-2', cuts: [`data:image/png;base64,${encodePng(image).toString('base64')}`], x: 0, y: 0, prompt: request.prompt
  })
  expect(next.layers[0]).toMatchObject({ x: layer.x, y: layer.y, body: { cuts: [cut, { durationMs: 120 }] } })
  const body = next.layers[0].body
  if (body.kind !== 'frames') throw new Error('프레임 레이어가 필요합니다.')
  expect(body.cuts[1].image).not.toEqual(cut.image)
})
