import { execFile } from 'node:child_process'
import { readFile, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { createErrorStore } from '../../src/core/errorStore'
import { writeJsonAtomic } from '../../src/core/fsx'
import { blankImage, decodePng, encodePng, setPixel } from '../../src/core/png'
import { tempDir, tempLibrary } from './helpers'

const pixelAsset = 'tile'
const pngData = (png: string) => Buffer.from(png.split(',')[1]!, 'base64')

describe('오류 기록', () => {
  it('실행 원본을 우선하고 옛 원문을 분류한다', async () => {
    const { root } = await tempLibrary()
    const store = createErrorStore(await tempDir())
    const failure = '견본의 칸 안에 색이 섞여 격자를 읽지 못했습니다.'
    async function run(id: string, state: string, code?: string) {
      const path = join(root, 'assets', pixelAsset, 'runs', id, 'run.json')
      await writeJsonAtomic(path, { view: {
        runId: id, number: 7, state, endedAt: '2026-12-15T09:00:00.000Z', task: { kind: 'stage' },
        target: { root, assetId: pixelAsset, stageId: '02-pixel' }, worker: { type: 'app', name: '픽셀' },
        failure: { reason: failure, code }
      } })
      return path
    }
    const path = await run('legacy', 'failed')
    const original = await readFile(path)
    await run('current', 'failed', 'grid-size')
    await run('stopped', 'canceled')
    await store.record(root, { id: 'legacy', operation: 'same-run', operationLabel: '픽셀', code: 'unknown', raw: '중복' })

    const { groups, unread } = await store.list(root)
    expect(unread).toBe(2)
    expect(groups.map(({ code, count }) => [code, count]).sort()).toEqual([['grid-mixed', 1], ['grid-size', 1]])
    expect(await store.detail(root, 'legacy')).toMatchObject({ code: 'grid-mixed', raw: failure, target: { runNumber: 7 } })
    expect(await store.detail(root, 'stopped')).toBeNull()
    expect(await readFile(path)).toEqual(original)
  })

  it('이미 기록된 부분 재요청 크기 오류에 실행과 같은 이름을 표시한다', async () => {
    const { root } = await tempLibrary()
    const reason = '칠한 곳만 다시 그린 시안의 크기는 원본과 같아야 합니다'
    await writeJsonAtomic(join(root, 'assets', pixelAsset, 'runs', 'painted', 'run.json'), { view: {
      runId: 'painted', state: 'failed', endedAt: '2026-12-17T09:00:00.000Z',
      failure: { code: 'unknown', reason: '실행 결과를 정리하지 못했습니다.', detail: reason }
    } })
    const store = createErrorStore(await tempDir())
    expect(await store.detail(root, 'painted')).toMatchObject({ code: 'painted-size', label: '칠한 곳만 다시 그린 시안의 가로세로 비율이 원본과 같아야 합니다' })
  })

  it('도구·계정과 시도 ID로 묶고 라이브러리마다 발생 확인을 기억한다', async () => {
    const first = await tempLibrary()
    const second = await tempLibrary()
    const app = await tempDir()
    const store = createErrorStore(app)
    const write = (root: string, id: string, account: string) => store.record(root, {
      id, operation: 'run', operationLabel: '실행', code: 'login-required',
      target: { tool: 'codex', account }, raw: '로그인이 필요합니다.'
    })
    await Promise.all([write(first.root, 'one', 'first'), write(first.root, 'one', 'first'), write(first.root, 'two', 'second')])
    await write(second.root, 'one', 'first')
    await store.acknowledge(first.root, ['one'])
    const reopened = createErrorStore(app)
    expect(await reopened.list(first.root)).toMatchObject({ unread: 1 })
    expect(await reopened.detail(first.root, 'one')).toMatchObject({ unread: false })
    expect(await reopened.detail(second.root, 'one')).toMatchObject({ unread: true })
    await write(first.root, 'three', 'first')
    const { groups, unread } = await reopened.list(first.root)
    expect(unread).toBe(2)
    expect(groups.map(g => [g.count, g.unread]).sort()).toEqual([[1, 1], [2, 1]])
    const detail = await reopened.detail(first.root, 'one')
    expect((await reopened.group(first.root, detail!.groupKey)).map(row => row.id).sort()).toEqual(['one', 'three'])
  })

  it('라이브러리 전 오류가 보이고 원문을 저장할 때 비밀과 길이를 제한한다', async () => {
    const { root } = await tempLibrary()
    const app = await tempDir()
    const store = createErrorStore(app)
    const raw = 'Authorization: Bearer xyz-password\npassword="sensitive value"\npostgres://u:long-secret@localhost\n' + 'a'.repeat(3100)
    await store.record(null, { id: 'before', operation: 'settings', operationLabel: '설정', code: 'unknown', raw })
    const detail = await store.detail(root, 'before')
    expect(detail?.label).toBe('원인을 확인하지 못했습니다')
    expect(detail?.raw).toHaveLength(2400)
    const persisted = await readFile(join(app, 'errors', 'occurrences', 'app', 'before.json'), 'utf8')
    for (const value of ['xyz-password', 'sensitive value', 'long-secret']) expect(persisted).not.toContain(value)
    await store.acknowledge(root, ['before'])
    expect(await store.list(null)).toMatchObject({ unread: 0 })
  })

  it('복합 환경 변수 값과 쿠키 헤더 전체를 저장하기 전에 가린다', async () => {
    const app = await tempDir()
    const store = createErrorStore(app)
    const raw = [
      'AWS_SECRET_ACCESS_KEY=EXAMPLE_VALUE_123456',
      'Cookie: session=example-one; sessionid=example-two',
      '{"cookie": "session=example-three; sessionid=example-four", "status": 401}',
      'Set-Cookie: session=example-five; Domain=example.test',
      'request failed'
    ].join('\n')
    const masked = [
      'AWS_SECRET_ACCESS_KEY=***', 'Cookie: ***', '{"cookie": "***", "status": 401}',
      'Set-Cookie: ***', 'request failed'
    ].join('\n')
    await store.record(null, { id: 'headers', operation: 'run', operationLabel: '실행', code: 'unknown', raw })
    const path = join(app, 'errors', 'occurrences', 'app', 'headers.json')
    expect(JSON.parse(await readFile(path, 'utf8'))).toMatchObject({ raw: masked })
    expect(await store.detail(null, 'headers')).toMatchObject({ raw: masked })
  })

  it('쿠키 헤더 없이 들어온 sessionid도 파일과 상세에서 가린다 · 덩어리 4차 7', async () => {
    const app = await tempDir()
    const store = createErrorStore(app)
    const raw = '저장 실패 sessionid=single-value; "SessionID": "two words"\n--session-id third'
    await store.record(null, { id: 'session', operation: 'blocks:save', operationLabel: '덩어리 저장 실패', code: 'ipc-rejected', raw })
    const masked = '저장 실패 sessionid=***; "SessionID": ***\n--session-id ***'
    const file = join(app, 'errors', 'occurrences', 'app', 'session.json')
    expect(JSON.parse(await readFile(file, 'utf8')).raw).toBe(masked)
    expect((await store.detail(null, 'session'))?.raw).toBe(masked)
  })

  it('실행의 구조화된 좌표를 읽고 PNG를 자르며 원본 밖의 참조는 읽지 않는다', async () => {
    const { root } = await tempLibrary()
    const work = join(root, 'assets', pixelAsset, 'runs', 'located', 'work')
    await writeJsonAtomic(join(work, '..', 'run.json'), { view: {
      runId: 'located', state: 'failed', endedAt: '2026-12-15T09:00:00.000Z',
      failure: { reason: '새 문구', code: 'grid-mixed' }
    } })
    await writeJsonAtomic(join(work, 'failure.json'), { code: 'grid-mixed', picture: {
      bounds: { x: 1, y: 1, w: 2, h: 2 }, cells: [{ x: 2, y: 1 }, { x: 0, y: 0 }], cellCount: 2
    } })
    const input = blankImage(4, 3)
    setPixel(input, 2, 1, '#ff0000')
    await writeFile(join(work, 'input.png'), encodePng(input))
    const store = createErrorStore(await tempDir())
    expect((await store.detail(root, 'located'))?.location?.picture?.cells).toEqual([{ x: 2, y: 1 }])
    const other = join(work, '..', '..', 'other')
    await writeJsonAtomic(join(other, 'run.json'), { view: {
      runId: 'other', state: 'failed', endedAt: '2026-12-15T09:00:00.000Z',
      failure: { reason: '다른 실행 실패', code: 'grid-mixed' }
    } })
    await symlink(work, join(other, 'work'), 'dir')
    const otherDetail = await store.detail(root, 'other')
    expect(otherDetail?.id).toBe('other')
    expect(otherDetail?.location?.picture).toBeUndefined()
    expect(await store.crop(root, 'other')).toBeNull()

    const crop = await store.crop(root, 'located')
    expect(crop).toMatchObject({ bounds: { x: 1, y: 1, w: 2, h: 2 }, cells: [{ x: 1, y: 0 }], cellCount: 2 })
    expect(decodePng(pngData(crop!.png))).toMatchObject({ width: 2, height: 2 })
    expect(await store.crop(root, '../located')).toBeNull()
  })

  it('옛 실행의 입력을 다시 검사한 위치는 당시 원인과 구분하고 명시한 오류 코드는 대체하지 않는다', async () => {
    const { root } = await tempLibrary()
    const raw = '견본 면에 빈 칸이 2개 있습니다.'
    const work = join(root, 'assets', pixelAsset, 'runs', 'old', 'work')
    const write = (code?: string) => writeJsonAtomic(join(work, '..', 'run.json'), { view: {
      runId: 'old', state: 'failed', endedAt: '2026-12-15T09:00:00.000Z', failure: { reason: raw, code }
    } })
    await write()
    await writeJsonAtomic(join(work, 'input.json'), {})
    await writeFile(join(work, 'input.png'), encodePng(blankImage(3, 3)))
    const store = createErrorStore(await tempDir(), async () => ({ code: 'frame-mismatch', picture: {
      bounds: { x: 1, y: 1, w: 2, h: 2 }, cells: [{ x: 2, y: 1 }], cellCount: 1
    } }))
    expect(await store.detail(root, 'old')).toMatchObject({ code: 'face-empty', raw })
    expect(await store.crop(root, 'old')).toMatchObject({ cells: [{ x: 1, y: 0 }], recheckedLabel: expect.any(String) })
    await write('face-empty')
    expect(await store.crop(root, 'old')).toBeNull()
  })

  it.skipIf(!process.env.W82_LIBRARY_COPY)('숲길 복사본의 네 옛 실패를 두 원인으로 묶고 모든 문제 칸을 자른다', async () => {
    const root = process.env.W82_LIBRARY_COPY!
    const exec = promisify(execFile)
    const store = createErrorStore(await tempDir(), async work => {
      const { stdout } = await exec('python3', ['-B', 'python/stage.py', '--failure-location', work])
      return JSON.parse(stdout) as unknown
    })
    const assetId = 'bd5a1ae9-f226-4711-bc7d-c138aaab4010'
    const ids = ['20261215234743-5c6e2ce9', '20261215234857-e77a2370', '20261215234911-bfaa18d8', '20261215234929-92ed75b9']
    const originals = () => Promise.all(ids.map(id => readFile(join(root, 'assets', assetId, 'runs', id, 'run.json'))))
    const before = await originals()
    const details = await Promise.all(ids.map(id => store.detail(root, id)))
    expect(details.map(row => row?.target.runNumber)).toEqual([11, 15, 16, 17])
    expect(details.map(row => row?.code).sort()).toEqual(['face-empty', 'face-empty', 'grid-mixed', 'grid-mixed'])
    const groups = new Set(details.map(row => row?.groupKey))
    expect(groups.size).toBe(2)
    const { groups: listed } = await store.list(root)
    expect(listed.filter(group => groups.has(group.key))).toHaveLength(2)
    for (const row of details) {
      expect(row?.target.assetId).toBe(assetId)
      expect(row?.location?.picture?.cells.length).toBeGreaterThan(0)
      const crop = await store.crop(root, row!.id)
      expect(crop).not.toBeNull()
      const image = decodePng(pngData(crop!.png))
      expect([image.width, image.height]).toEqual([crop!.bounds.w, crop!.bounds.h])
    }
    expect(await originals()).toEqual(before)
  }, 30000)
})
