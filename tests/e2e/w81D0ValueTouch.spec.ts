import { _electron as electron, expect, test } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { createEffectValues } from '../../src/core/methods/effectValues'
import { EFFECT_VALUES_STAGE } from '../../src/shared/effects/editor'
import { newEffectLayer, TEMPLATES } from '../../src/shared/effects/params'

test('값 손질 IPC에서 기준 그림을 보관하고 판으로 저장한다', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-values-touch-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '값 손질 시험')
    const asset = await createEffectValues(lib, { name: '고리', document: { layers: [newEffectLayer('ring', TEMPLATES.ring)] } })
    const app = await electron.launch({
      args: ['.', `--user-data-dir=${join(temp, 'user')}`],
      env: { ...process.env, AIXEL_LIBRARY: lib.root }
    })
    try {
      const page = await app.firstWindow()
      const result = await page.evaluate(async (target) => {
        const api = window.aixelEffectEditor
        function read<T>(reply: { ok: true; value: T } | { ok: false; error: string }): T {
          if (!reply.ok) throw new Error(reply.error)
          return reply.value
        }
        const opened = read(await api.open(target))
        const layerId = 'ring'
        const key = { layerId, cutId: opened.timelines[0].cuts[0].id }
        const sample = read(await api.sample(target, { ...key, hash: opened.hash }))
        const touched = read(await api.act(target, { type: 'write-touch', hash: opened.hash, key,
          fingerprint: sample.basis.fingerprint, pixels: [{ x: 0, y: 0, color: '#ff000080' }] }))
        const saved = read(await api.act(target, { type: 'save', hash: touched.hash }))
        const document = read(await api.version(target, saved.versions.at(-1)!))
        const changed = read(await api.act(target, { type: 'set-sampling', hash: saved.hash, layerId,
          sampling: { canvas: { width: sample.basis.width + 1, height: sample.basis.height, origin: sample.basis.origin } } }))
        const reference = read(await api.touchReference(target, { ...key, hash: changed.hash }))
        const stale = await api.sample(target, { ...key, hash: opened.hash })
        return { state: touched.touchStatuses[0].state, savedCut: document.touches?.[0].cutId,
          detached: changed.touchStatuses[0].state, referenceKept: reference === sample.baseline, staleRejected: !stale.ok }
      }, { root: lib.root, assetId: asset.meta.assetId, stageId: EFFECT_VALUES_STAGE })
      expect(result).toEqual({ state: 'attached', savedCut: 'sample-1', detached: 'detached', referenceKept: true, staleRejected: true })
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
