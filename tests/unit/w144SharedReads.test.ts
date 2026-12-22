import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { openAsset, type AssetHandle } from '../../src/core/asset'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { createCharacter } from '../../src/core/stages/character'
import { readCharacterTasks } from '../../src/core/stages/characterTasks'
import { graphLock, listStagesReadOnly, openStage, setOutline } from '../../src/core/stages/state'

let temp: string
let asset: AssetHandle
let target: { root: string; assetId: string }

beforeEach(async () => {
  registerBuiltinMethods()
  temp = await mkdtemp(join(tmpdir(), 'aixel-w144-'))
  const library = await createLibrary(join(temp, 'lib'), '시험')
  const made = await createCharacter(library.root, { name: '병정', request: '병정', gameId: null, partRig: 'biped', mannequin: true })
  target = { root: library.root, assetId: made.asset.meta.assetId }
  asset = await openAsset(library, target.assetId)
})
afterEach(() => rm(temp, { recursive: true, force: true }))

/** Asks `read` ten times while another writer holds the asset, then lets it go. */
async function askedWhileHeld<T>(read: () => Promise<T>): Promise<T[]> {
  let release = (): void => undefined
  let holding = (): void => undefined
  const held = new Promise<void>((resolve) => { holding = resolve })
  const writer = graphLock(asset, () => new Promise<void>((resolve) => { release = resolve; holding() }))
  await held
  const asked = Array.from({ length: 10 }, read)
  await new Promise((resolve) => setTimeout(resolve, 200))
  release()
  await writer
  return Promise.all(asked)
}

it('W144: 잠금을 기다리는 같은 읽기는 한 번만 읽고 답을 함께 쓴다', async () => {
  for (const read of [
    () => readCharacterTasks(target), () => listStagesReadOnly(target), () => openStage({ ...target, stageId: '06-parts' })
  ]) {
    const views = await askedWhileHeld<unknown>(read)
    expect(new Set(views).size).toBe(1)
    expect(await read()).not.toBe(views[0])
  }
})

it('W144: 저장한 뒤 부른 읽기는 앞서 시작한 읽기를 쓰지 않아 저장한 값을 본다', async () => {
  for (const required of [false, true, false]) {
    const before = listStagesReadOnly(target)
    await setOutline(target, required)
    expect((await listStagesReadOnly(target)).graph.outline).toBe(required)
    await before
  }
})

it('W144: 몸 설정을 바꾼 뒤 부른 읽기는 바꾸기 전에 기다리던 읽기의 오류를 받지 않는다', async () => {
  let release = (): void => undefined
  let holding = (): void => undefined
  const held = new Promise<void>((resolve) => { holding = resolve })
  const writer = graphLock(asset, () => new Promise<void>((resolve) => { release = resolve; holding() }))
  await held
  const old = readCharacterTasks(target).then(() => 'read', (error: Error) => error.message)
  await new Promise((resolve) => setTimeout(resolve, 200))
  const path = join(asset.dir, 'meta.json')
  const meta = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>
  await writeFile(path, JSON.stringify({ ...meta, rigConfigurations: { active: 1, revision: 1, saved: {} } }))
  const next = readCharacterTasks(target).then(() => 'read', (error: Error) => error.message)
  await new Promise((resolve) => setTimeout(resolve, 200))
  release()
  await writer
  expect(await old).toContain('몸 설정이 바뀌었습니다')
  expect(await next).toBe('read')
})
