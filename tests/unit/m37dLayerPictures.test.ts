import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { applyLayerPicture, drawLayerPictures, layerPng, layerPicturePrompt, layerPictureReference } from '../../src/core/ai/layerPictures'
import { BlobStore } from '../../src/core/blobs'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import type { LayerPictureRequest } from '../../src/shared/layered/pictureRequests'
import { layeredFromTemplate } from '../../src/shared/layered/templates'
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
const python = process.env.AIXEL_TEST_PYTHON

it('요청에 바탕 캔버스와 그릴 상자, 컷 수와 격자를 적습니다', () => {
  const prompt = layerPicturePrompt(doc, frames, [RED, DARK])
  expect(prompt).toContain('총 3장까지만')
  expect(prompt).toContain('reference-01.png')
  expect(prompt).toContain('8×6px')
  expect(prompt).toContain('(2, 1)')
  expect(prompt).toContain('컷 6장')
  expect(prompt).toContain('3열 × 2행')
  expect(layerPicturePrompt(doc, { ...frames, layerId: 'stream', part: 'mask', count: 1 }, [RED])).toContain('흰색(#ffffff)')
  expect(layerPicturePrompt(doc, { ...frames, layerId: 'stream', part: 'pattern', count: 1 }, [RED])).toContain('2×3')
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
  expect(layerPicturePrompt(current, request, [RED], true)).toContain('reference-03-layer.png')
  expect(layerPicturePrompt(current, request, [RED], true)).toContain('선택한 컷은 cut-2')
  setPixel(image, 0, 0, RED)
  const next = await applyLayerPicture(current, [RED], blobs, 'spray', {
    part: 'picture', cutId: 'cut-2', cuts: [`data:image/png;base64,${encodePng(image).toString('base64')}`], x: 0, y: 0, prompt: request.prompt
  })
  expect(next.layers[0]).toMatchObject({ x: layer.x, y: layer.y, body: { cuts: [cut, { durationMs: 120 }] } })
  const body = next.layers[0].body
  if (body.kind !== 'frames') throw new Error('프레임 레이어가 필요합니다.')
  expect(body.cuts[1].image).not.toEqual(cut.image)
})

describe.skipIf(!python)('M37d 후보 픽셀화', () => {
  it('투명 여백과 각 컷 안의 좌표를 보존하고 선택한 컷과 위치를 담습니다', async () => {
    const sheet = blankImage(36, 18)
    for (let i = 0; i < 6; i++) {
      const left = (i % 3) * 12 + 3 * (i % 4)
      const top = Math.floor(i / 3) * 9 + 3
      for (let dx = 0; dx < 3; dx++) for (let dy = 0; dy < 3; dy++) setPixel(sheet, left + dx, top + dy, RED)
    }
    const { result, root } = await fakeRequest(encodePng(sheet), frames)
    expect(result.candidates).toHaveLength(3)
    const { cuts } = result.candidates[1]
    expect(cuts).toHaveLength(6)
    for (const [i, png] of cuts.entries()) {
      const { image } = layerPng(png, 4, 3)
      expect(pixelAt(image, i % 4, 1)).toBe(RED)
      expect(pixelAt(image, i % 4, 0)).toBeNull()
    }
    const blobs = new BlobStore(join(root, 'blobs'))
    const chosen = await applyLayerPicture(doc, [DARK, RED], blobs, 'spray', { part: 'picture', cuts, x: -1, y: 3, prompt: frames.prompt })
    expect(chosen.layers[0]).toMatchObject({ x: -1, y: 3, prompt: frames.prompt })
    const body = chosen.layers[0].body
    if (body.kind !== 'frames') throw new Error('프레임 레이어가 필요합니다.')
    expect(body.cuts).toHaveLength(6)
    expect(await blobs.get(body.cuts[1].image)).toEqual(layerPng(cuts[1], 4, 3).bytes)
  })

  it('마스크에 나타나는 칸은 흰색, 나머지는 투명으로 맞춥니다', async () => {
    const mask = blankImage(4, 3)
    setPixel(mask, 0, 0, '#000000')
    setPixel(mask, 1, 0, '#808080')
    setPixel(mask, 2, 0, '#7f7f7f')
    setPixel(mask, 3, 0, '#ffffff')
    const { result } = await fakeRequest(encodePng(mask), { layerId: 'stream', part: 'mask', count: 1, prompt: '마스크' })
    const { image } = layerPng(result.candidates[0].cuts[0], 4, 3)
    expect(Array.from({ length: 4 }, (_, x) => pixelAt(image, x, 0))).toEqual([null, '#ffffff', null, '#ffffff'])
  })

  it('캔버스 크기로 받은 폭포 마스크를 물줄기 위치에서 픽셀 크기 그대로 자릅니다', async () => {
    const bytes = await readFile(new URL('../fixtures/m37-waterfall-mask.png', import.meta.url))
    const source = decodePng(bytes)
    const document = layeredFromTemplate('waterfall', { width: source.width, height: source.height })
    const stream = document.layers.find(({ id }) => id === 'stream')!
    if (stream.body.kind !== 'scroll') throw new Error('흐르는 그림이 필요합니다.')
    const { width, height } = stream.body
    const { result } = await fakeRequest(bytes, { layerId: stream.id, part: 'mask', count: 1, prompt: '마스크' }, document)
    const { image } = layerPng(result.candidates[1].cuts[0], width, height)
    const expected = blankImage(width, height)
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (pixelAt(source, stream.x + x, stream.y + y) === '#ffffff') setPixel(expected, x, y, '#ffffff')
      }
    }
    expect(Buffer.compare(image.data, expected.data)).toBe(0)
  })
})

async function fakeRequest(source: Buffer, request: LayerPictureRequest, document = doc) {
  const root = await tempDir()
  const stageScripts = join(root, 'resources', 'stages')
  await mkdir(stageScripts, { recursive: true })
  await writeFile(join(root, 'drawing.png'), source)
  await symlink(join(process.cwd(), 'resources', 'stages', 'gen.sh'), join(stageScripts, 'gen.sh'))
  const codex = join(root, 'codex')
  await writeFile(codex, `#!/bin/sh
[ "$1" = 'exec' ] && [ "$2" = '-c' ] && [ "$3" = 'model_reasoning_effort="medium"' ] || exit 1
for i in 1 2 3; do cp "$LAYER_TEST_DRAWING" "out/candidate-$i.png"; done
`, { mode: 0o755 })
  await symlink(join(process.cwd(), 'python'), join(root, 'python'), 'dir')
  const base = blankImage(document.canvas.width, document.canvas.height)
  setPixel(base, 1, base.height - 1, DARK)
  const result = await drawLayerPictures(root, document, encodePng(base), [DARK, RED], request, {
    resourceRoot: root, pythonPath: python!, env: { ...process.env, AIXEL_CODEX_EXECUTABLE: codex, AIXEL_DRAW_EFFORT: 'high', LAYER_TEST_DRAWING: join(root, 'drawing.png') }
  })
  return { root, result }
}

it('레이어 그림을 취소하면 하위 도구까지 끝내고 픽셀 변환을 시작하지 않습니다', async () => {
  const root = await tempDir()
  const scripts = join(root, 'resources', 'stages')
  const ready = join(root, 'ready')
  const survived = join(root, 'survived')
  await mkdir(scripts, { recursive: true })
  await writeFile(join(scripts, 'gen.sh'), `#!/bin/sh
(trap '' TERM; sleep 1; touch "$SURVIVED") &
touch "$READY"
wait
`, { mode: 0o755 })
  const base = blankImage(8, 6)
  setPixel(base, 1, 1, DARK)
  const abort = new AbortController()
  const result = drawLayerPictures(root, doc, encodePng(base), [DARK, RED], frames, {
    resourceRoot: root, pythonPath: '/missing-python', signal: abort.signal,
    env: { ...process.env, READY: ready, SURVIVED: survived }
  })
  const canceled = expect(result).rejects.toThrow('그림 요청을 취소했습니다.')
  try {
    await expect.poll(async () => readFile(ready).then(() => true, () => false)).toBe(true)
  } finally {
    abort.abort(new Error('그림 요청을 취소했습니다.'))
  }
  await canceled
  await new Promise((resolve) => setTimeout(resolve, 1100))
  await expect(readFile(survived)).rejects.toMatchObject({ code: 'ENOENT' })
}, 10_000)
