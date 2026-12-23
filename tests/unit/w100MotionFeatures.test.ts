import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { StageStore } from '../../src/core/stage'
import { createCharacter, DESIGN } from '../../src/core/stages/character'
import { pinnedMotionFeatures } from '../../src/core/stages/designRedraw'
import { pixelDocument } from '../../src/core/stages/pictures'
import { versionRef } from '../../src/core/stages/state'

const colors = ['#000000', '#ffffff', '#7c3412', '#aa5124', '#264380', '#37569d']
const sample = { x: 21 / 64, y: 20 / 64, width: 2 / 64, height: 2 / 64 }

it('고정한 디자인 판과 후보가 일치할 때만 특징 글을 쓰고 시안 표본은 가져오지 않는다', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'motion-reference-'))
  try {
    registerBuiltinMethods()
    const library = await createLibrary(join(folder, 'lib'), 'motion')
    const { asset } = await createCharacter(library.root, { name: '시험', request: '서 있는 사람', gameId: null })
    const stage = new StageStore<PixelDocument>(asset, DESIGN)
    const candidateId = 'picked'
    await stage.createDraft(pixelDocument(64, 64, colors), 'human', { inputs: [], startedFrom: null, candidateId })
    const version = await stage.commitVersion('human')
    const inputs = [versionRef(asset, version)]
    const text = { id: 'a', name: '겉옷', note: '두 가지 명암' }
    const received = { runId: 'selected', result: { hash: 'pixel' } }
    const candidates = { [candidateId]: { features: [{ ...text, box: sample, sample }], pixelization: { received } } }
    async function save(n: number, id: string, hash = 'pixel') {
      const versions = { [n]: { candidateId: id, runId: received.runId, fitted: { hash } } }
      await writeFile(join(asset.dir, 'design-redraw.json'), JSON.stringify({ schemaVersion: 1, candidates, versions }))
    }
    expect(await pinnedMotionFeatures(asset, inputs)).toEqual([])
    await save(version.version + 1, candidateId)
    expect(await pinnedMotionFeatures(asset, inputs)).toEqual([])
    await save(version.version, 'other')
    expect(await pinnedMotionFeatures(asset, inputs)).toEqual([])
    await save(version.version, candidateId, 'other')
    expect(await pinnedMotionFeatures(asset, inputs)).toEqual([])
    await save(version.version, candidateId)
    expect(await pinnedMotionFeatures(asset, [{ ...inputs[0], hash: 'stale' }, ...inputs])).toEqual([])
    const features = await pinnedMotionFeatures(asset, inputs)
    expect(features).toEqual([text])
    candidates[candidateId].features[0].note = '확정한 뒤 바꾼 설명'
    Object.assign(candidates[candidateId], { pixelization: { previous: received, received: null } })
    await save(version.version, candidateId)
    expect(await pinnedMotionFeatures(asset, inputs)).toEqual([])
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})
