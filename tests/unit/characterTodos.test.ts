import { describe, expect, it, vi } from 'vitest'
import { openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import { readRigFolder } from '../../src/core/methods/pixel/rigFolderIo'
import { PIXEL_SCHEMA_VERSION, type PixelDocument } from '../../src/core/methods/pixel/document'
import { StageStore } from '../../src/core/stage'
import { stageContext } from '../../src/core/stages/character'
import { listCharacterTodos } from '../../src/core/stages/characterTodos'
import { openStage, saveStageArtifacts } from '../../src/core/stages/state'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { CharacterTodosView } from '../../src/shared/characterTodos'
import type { RunView } from '../../src/shared/runs'
import { runLoginDetails, runLoginText } from '../../src/renderer/common/runLogin'
import { todoRows } from '../../src/renderer/stage/todoRows'
import { DARK, RED, tempDir, tempLibrary, writeSamplePng } from './helpers'

const JOINTS = '05-joints'

/** A biped character whose 05 draft holds a two-bone rig moved by hand (no 05 checks under its hash). */
async function movedJoints() {
  const lib = await tempLibrary()
  const { assetId } = await importPicture(lib, await writeSamplePng(await tempDir()), { name: '시험', palette: [DARK, RED] })
  const meta = join(lib.root, 'assets', assetId, 'meta.json')
  await writeFile(meta, JSON.stringify({ ...JSON.parse(await readFile(meta, 'utf8')), partRig: 'biped' }))
  const asset = await openAsset(lib, assetId)
  const { layer } = await readRigFolder({
    rig: {
      version: 1, char: 'test', body: 'biped', canvas: [4, 4], ground_y: 3, height: 4,
      bones: [{ name: 'root', parent: null, pivot: [1, 3], radius: 1, part: 'torso' }, { name: 'neck', parent: 'root', pivot: [1, 1], radius: 1, part: 'torso' }],
      ik: {}, slots: [{ name: 'torso', bone: 'root', part: 'torso', bones: ['root', 'neck'] }],
      tips: { neck: [1, 0] }, rest: null, thickness: {}, edits: [], symbols: { '.': null, '1': DARK, '2': RED }, base: 'base.png'
    },
    parts: { torso: { at: [1, 0], rows: ['2', '1', '1', '1'] } }
  }, { blobs: asset.blobs }, { layerId: 'rig', frameId: 'f1' })
  const doc: PixelDocument = { schemaVersion: PIXEL_SCHEMA_VERSION, width: 4, height: 4, palette: [DARK, RED], frames: [{ id: 'f1', durationMs: 100 }], tags: [], layers: [layer] }
  const stage = new StageStore<PixelDocument>(asset, JOINTS)
  await stage.createDraft(doc, 'tool:test')
  return { target: { root: lib.root, assetId }, stage }
}

const blocks = (view: CharacterTodosView, stageId: string): string[] =>
  view.rows.filter((row) => row.stageId === stageId && row.status === 'block').map(({ id }) => id).sort()

describe('할 일 목록 (M11e 리뷰 고침)', () => {
  it('단계 화면이 막는 검사를 목록도 같은 함수로 보이고, 검사 결과가 저장되면 뺀다', async () => {
    const { target, stage } = await movedJoints()
    const todos = await listCharacterTodos(target)
    expect(todos.rows.find(({ id }) => id.startsWith(`${JOINTS}:jointsChecked`))).toMatchObject({ status: 'block', stage: expect.any(String) })
    const screen = await openStage({ ...target, stageId: JOINTS })
    const shown = (screen.checks?.checks ?? []).filter(({ ok, level }) => !ok && level === 'block').map(({ id, frameId }) => `${JOINTS}:${id}:${frameId ?? ''}`)
    expect(blocks(todos, JOINTS)).toEqual(shown.sort())

    await saveStageArtifacts(await stageContext({ ...target, stageId: JOINTS }), (await stage.readDraft()).document, { checks: [], proposals: [] })
    expect((await listCharacterTodos(target)).rows.some(({ id }) => id.startsWith(`${JOINTS}:jointsChecked`))).toBe(false)
  })

  it('확정한 판과 같은 작업본은 줄이 없고, 바뀐 때를 알려 멈춘 실행 줄을 뺀다', async () => {
    const { target, stage } = await movedJoints()
    const before = await listCharacterTodos(target)
    expect(before.rows.some((row) => row.stageId === JOINTS)).toBe(true)
    const stopped = run(before.changedAt[JOINTS]!)
    expect(todoRows(before, [stopped], null).map(({ id }) => id)).toContain(stopped.runId)

    // The version's time has to be later than the draft's, or the stopped run would not count as before it.
    await vi.waitUntil(() => Date.now() > Date.parse(before.changedAt[JOINTS]!), { interval: 1 })
    const version = await stage.commitVersion('human')
    const after = await listCharacterTodos(target)
    expect(after.rows.some((row) => row.stageId === JOINTS)).toBe(false)
    expect(after.changedAt[JOINTS]).toBe(version.committedAt)
    expect(todoRows(after, [stopped], null).map(({ id }) => id)).not.toContain(stopped.runId)
  })

  it('로그인 첫 줄은 계정만 쓰고, 폴더와 실행 명령은 자세히에 둔다', () => {
    const failed = {
      ...run('2026-11-02T00:00:00Z'),
      worker: { type: 'cli', choice: { tool: 'codex', account: '작업 계정', model: null, effort: null } } as const,
      accountOverride: '/private/tmp/qa-codex',
      failure: { reason: '실행이 멈췄습니다.', detail: 'Please run codex login' }
    }
    expect(runLoginText(failed)).toBe('Codex · 계정 작업 계정 · 다시 로그인 필요')
    expect(runLoginDetails(failed)).toContain('CODEX_HOME을 다음 폴더로 지정한 뒤')
    expect(runLoginDetails(failed)).toContain('/private/tmp/qa-codex')
    expect(runLoginDetails(failed)).toContain('codex login')
  })

  it('시트를 그린 AI가 아니라 멈춘 AI의 로그인을 안내한다', () => {
    const failed = {
      ...run('2026-11-02T00:00:00Z'),
      worker: { type: 'cli', choice: { tool: 'codex', account: '작업 계정', model: null, effort: null } } as const,
      accountOverride: '/private/tmp/qa-codex',
      failure: { reason: '실행 결과를 정리하지 못했습니다.', detail: 'Not logged in · Please run /login', ai: { tool: 'claude', account: null } as const }
    }
    expect(runLoginText(failed)).toBe('Claude · 기본 계정 · 다시 로그인 필요')
    expect(runLoginDetails(failed)).toBe('터미널에서 claude를 열어 /login을 실행하세요.')
  })

  it('지정 계정은 폴더 이름만 첫 줄에 쓰고 전체 경로는 자세히에 둔다', () => {
    const account = '/private/tmp/qa-codex/'
    const failed = {
      ...run('2026-11-02T00:00:00Z'),
      worker: { type: 'cli', choice: { tool: 'codex', account, model: null, effort: null } } as const,
      failure: { reason: '실행이 멈췄습니다.', detail: 'Please run codex login' }
    }
    expect(runLoginText(failed)).toBe('Codex · 계정 qa-codex · 다시 로그인 필요')
    expect(runLoginDetails(failed)).toContain(account)
  })

  it('지금 연 단계의 줄이 맨 위, 그 안에서는 막힘, 판단 대기, 알림 순', () => {
    const row = (id: string, stageId: string, status: 'block' | 'decision' | 'notice') =>
      ({ id, stageId, stage: stageId, status, problem: '', remedy: '', focus: { kind: 'status' as const } })
    const view: CharacterTodosView = {
      rows: [row('a', '04-touch', 'block'), row('b', 'walk', 'notice'), row('c', 'walk', 'block'), row('d', '06-parts', 'decision')],
      stageLabels: {}, changedAt: {}, poseReviewRuns: []
    }
    expect(todoRows(view, [], 'walk').map(({ id }) => id)).toEqual(['c', 'b', 'a', 'd'])
  })
})

/** A Claude run on 05 that stopped just after `at`. */
function run(at: string): RunView {
  const ended = new Date(Date.parse(at) + 1).toISOString()
  return {
    runId: 'run-1', number: 1, target: { root: '/lib', assetId: 'a', stageId: JOINTS }, task: { kind: 'stage' },
    worker: { type: 'cli', choice: { tool: 'claude', account: null, model: null, effort: null } }, state: 'failed', stopping: false, ahead: null,
    queuedAt: at, startedAt: at, endedAt: ended, progress: { done: null, total: null, lastLine: '', lastLineAt: null },
    message: null, failure: { reason: '실행이 멈췄습니다.', detail: null }, cancelReason: null, decision: null, baseHash: null,
    refused: [], lateResultRefused: false
  }
}
