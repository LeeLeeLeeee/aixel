import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { motionStageId, readMotionReview, recordMotionReview, versionReview } from '../../src/core/stages/motions'
import { pixelDocument } from '../../src/core/stages/pictures'
import { DARK, RED, tempDir, tempLibrary, writeSamplePng } from './helpers'

it('방향마다 자세 판과 초안 해시, 다섯 검사, 검토 여부를 판에 남긴다', async () => {
  const lib = await tempLibrary()
  const { assetId } = await importPicture(lib, await writeSamplePng(await tempDir()), { name: '시험', palette: [DARK, RED] })
  const asset = await openAsset(lib, assetId)
  const stages = [0, 1].map(() => new StageStore<PixelDocument>(asset, motionStageId(randomUUID())))
  for (const [i, stage] of stages.entries()) {
    const doc = pixelDocument(6 + i, 4, [DARK, RED])
    const draftHash = documentHash(doc)
    doc.frames[0].durationMs = 220
    const draft = await stage.createDraft(doc, 'human')
    const motion = {
      source: 'model-draft' as const, poseVersion: 2, draftHash, review: i ? documentHash({ report: '검토' }) : 'skipped',
      resultChecks: [{ id: doc.frames[0].id, checks: { 빈칸: 0, 중심: 0, 바닥: 0, 디딤: 0, '팔레트 밖 색': 0 } }]
    }
    await stage.withLock(async () => stage.publishVersionInLock(await stage.prepareVersion(draft, { motion })))
    const version = await stage.readVersion(1)
    expect(version).toMatchObject(motion)
    expect(version.draftHash).not.toBe(version.documentHash)
    expect(versionReview(version, null)).toBe(i ? '검토함' : '검토 안 함')
  }
})

it('검토한 그림의 한 칸을 바꾸면 지난 검토는 바꾸기 전 그림에서만 읽힌다', async () => {
  const lib = await tempLibrary()
  const { assetId } = await importPicture(lib, await writeSamplePng(await tempDir()), { name: '시험', palette: [DARK, RED] })
  const asset = await openAsset(lib, assetId)
  const stage = new StageStore<PixelDocument>(asset, motionStageId(randomUUID()))
  const image = blankImage(6, 4)
  const hash = async () => documentHash(pixelDocument(6, 4, [DARK, RED], await asset.blobs.put(encodePng(image), 'png')))
  setPixel(image, 1, 1, RED)
  const seen = await hash()
  const source = { assetId, stageId: '06-parts', version: 1, hash: seen }
  await recordMotionReview(stage, seen, source, 'claude', '검토함', [])
  setPixel(image, 1, 1, DARK)
  expect(await readMotionReview(stage, await hash(), source)).toBeNull()
  expect(await readMotionReview(stage, seen, source)).toMatchObject({ tool: 'claude' })
})
