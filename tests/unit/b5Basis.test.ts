import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { saveAssetMeta } from '../../src/core/asset'
import { writeJsonAtomic } from '../../src/core/fsx'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { StageStore, type InputRef } from '../../src/core/stage'
import { addDirections, createCharacter, JOINTS, PARTS, PIXEL, TOUCH } from '../../src/core/stages/character'
import { readCharacterTasks } from '../../src/core/stages/characterTasks'
import { directionPictures, pixelDocument } from '../../src/core/stages/pictures'
import { versionRef } from '../../src/core/stages/state'
import { characterSteps } from '../../src/shared/characterSteps'
import { MANNEQUIN_STAGE } from '../../src/shared/mannequin'
import { DIRECTIONS_STAGE, directionSetWhy, type DirectionSet } from '../../src/shared/rig'
import { tempLibrary } from './helpers'

describe('B5 기준 그림의 픽셀과 확정 입력', () => {
  it.each([
    ['side', undefined, undefined, {}],
    ['top-down', 'top-down', 'e', { w: 'e' }],
    ['top-down', 'top-down', 's', {}],
    ['quarter', 'quarter', 'se', { sw: 'se' }]
  ] as const)('%s 게임의 %s 묶음에서 %s 기준과 각 판의 입력을 읽는다', async (camera, set, base, flip) => {
    const lib = await tempLibrary()
    await writeJsonAtomic(join(lib.root, 'profiles', 'test.json'), {
      schemaVersion: 1, gameId: 'test', version: 1, view: 'side', camera, tileSize: null, referenceHeight: null,
      palette: ['#773300'], style: '테스트', characters: [], items: []
    })
    const { asset } = await createCharacter(lib.root, { name: '달이 사본', request: '사람', gameId: 'test', partRig: 'biped', mannequin: true })
    const target = { root: lib.root, assetId: asset.meta.assetId }
    const image = blankImage(16, 16)
    setPixel(image, 3, 6, '#773300')
    const picture = async () => pixelDocument(16, 16, ['#773300'], await asset.blobs.put(encodePng(image), 'png'))
    const first = await picture()
    const publish = async (id: string, document: PixelDocument, inputs: InputRef[] = []) => {
      const store = new StageStore<PixelDocument>(asset, id)
      if (await store.hasDraft()) await store.replaceDraft(document, 'human', { inputs, startedFrom: inputs[0] }, await store.readDraft())
      else await store.createDraft(document, 'human', { inputs, startedFrom: inputs[0] })
      return versionRef(asset, await store.commitVersion('human', inputs))
    }
    await publish(PIXEL, first)
    const touch1 = await publish(TOUCH, first)
    const model = await publish(MANNEQUIN_STAGE, first, [touch1])
    const joints = await publish(JOINTS, first, [touch1, model])
    const parts = await publish(PARTS, first, [joints])
    asset.meta.motions = { 걷기: 'walk', 인사: 'wave', 달리기: 'run' }
    await saveAssetMeta(asset)
    await publish('motion-walk', first, [parts])
    await publish('motion-wave', first, [touch1])
    if (set && base) {
      await addDirections(target, set)
      const otherImage = blankImage(16, 16)
      setPixel(otherImage, 5, 8, '#773300')
      const other = pixelDocument(16, 16, ['#773300'], await asset.blobs.put(encodePng(otherImage), 'png'))
      const drawn = { [set === 'quarter' ? 'ne' : 'n']: other.frames[0].id }
      const directions: DirectionSet = { set, base, drawn, flip }
      await publish(DIRECTIONS_STAGE, { ...other, directions }, [parts])
    }
    expect((await readCharacterTasks(target)).basisChange).toBeUndefined()

    const cells = (set ? [4, 5, 6] : [4, 5, 6, 7, 8]).map((x) => ({ x, y: 6 }))
    for (const { x, y } of cells) setPixel(image, x, y, '#773300')
    const second = await picture()
    const touch2 = await publish(TOUCH, second)
    await publish('motion-run', second, [touch2])
    const tasks = await readCharacterTasks(target)
    expect(tasks.basisChange).toEqual({ previous: 1, cells })
    expect(tasks.graph.directionSet).toBe(set ?? null)
    const stale = [MANNEQUIN_STAGE, JOINTS, PARTS, 'motion-walk', 'motion-wave', ...(set ? [DIRECTIONS_STAGE] : [])]
    expect(tasks.staleConfirmedStages).toEqual(expect.arrayContaining(stale))
    expect(tasks.staleConfirmedStages).toHaveLength(stale.length)
    const motions = Object.entries(asset.meta.motions).map(([name, id]) => ({
      name, stageId: `motion-${id}`, hasDraft: false, version: 1, sourceVersion: id === 'run' ? 2 : 1, upstreamChanged: false
    }))
    expect(characterSteps(tasks, motions).filter((step) => step.stale && step.group !== 'drawing').map(({ id }) => id))
      .toEqual(['blocks', 'joints', 'pose', 'motion-walk', 'motion-wave', ...(set ? ['directions'] : [])])
    if (set && base) {
      const direction = await new StageStore<PixelDocument>(asset, DIRECTIONS_STAGE).latestVersion()
      if (!direction) throw new Error('확정한 방향 그림 없음')
      const drawn = set === 'quarter' ? 'ne' : 'n'
      expect(direction).toMatchObject({ version: 1, inputs: [parts], document: { directions: { set, base, flip, drawn: { [drawn]: expect.any(String) } } } })
      const pictures = await directionPictures(asset, direction.document, first)
      expect(pictures?.[0]).toMatchObject({ direction: base, kind: 'base' })
      const picture = (name: string) => {
        const preview = pictures?.find(({ direction }) => direction === name)?.preview
        if (!preview) throw new Error(`${name} 방향 그림 없음`)
        return decodePng(Buffer.from(preview.split(',')[1], 'base64'))
      }
      expect(pixelAt(picture(base), 3, 6)).toBe('#773300')
      expect(pixelAt(picture(base), 4, 6)).toBeNull()
      expect(pixelAt(picture(drawn), 5, 8)).toBe('#773300')
      for (const name of Object.keys(flip)) expect(pixelAt(picture(name), 12, 6)).toBe('#773300')
    }
    await publish(TOUCH, { ...second, layers: second.layers.map((layer) => ({ ...layer, name: '그림은 같고 층 이름만 바꿈' })) })
    expect((await readCharacterTasks(target)).basisChange).toEqual({ previous: 2, cells: [] })
    const newest = (await new StageStore<PixelDocument>(asset, TOUCH).latestVersion())!.document
    await publish(TOUCH, newest)
    expect((await readCharacterTasks(target)).basisChange).toBeUndefined()
  })

  it('camera가 view보다 우선하고 camera가 없는 옛 탑뷰는 두 묶음과 쿼터뷰의 몸 조건을 지원한다', () => {
    expect(directionSetWhy({ view: 'top', camera: 'side' }, false, 'top-down')).toContain('옆모습')
    expect(directionSetWhy({ view: 'side', camera: 'top-down' }, true, 'top-down')).toBeNull()
    expect(directionSetWhy({ view: 'top', camera: 'top-down' }, false, 'quarter')).toContain('탑다운')
    expect(directionSetWhy({ view: 'side', camera: 'quarter' }, true, 'quarter', true)).toBeNull()
    expect(directionSetWhy({ view: 'top' }, false, 'top-down')).toBeNull()
    expect(directionSetWhy({ view: 'top' }, false, 'quarter')).toBeNull()
    expect(directionSetWhy({ view: 'top' }, true, 'quarter')).toContain('모형 단계')
  })
})
