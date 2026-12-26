// W81 F2: a copy of the onboarding 톨 with its walk forgotten, and stand-in AIs.
import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { chmod, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { AssetHandle } from '../../src/core/asset'
import { registerBuiltinMethods } from '../../src/core/methods'
import { prepareTaskFixture, writeTestSettings } from './taskFixture'
import { onboarding } from './w74LnFixture'

// W166: the stand-in AI paints a posed motion's cuts on the game's grid.
const drawCuts = `if [ -f "$PWD/job.json" ]; then
  node "${resolve('tests/fixtures/fake-pose-cuts.mjs')}" "$@" "$PWD" || exit 1
  echo '{"type":"turn.completed"}'
  exit 0
fi`

/** 톨 as saved before a body kept its cut: 모형, 관절 and 부위 without the pose, cut and starting cut they came from. */
export async function forgetCut(asset: AssetHandle): Promise<void> {
  for (const id of ['mannequin', '05-joints', '06-parts']) {
    const dir = join(asset.dir, 'stages', id)
    const files = [join(dir, 'draft.json'), ...(await readdir(join(dir, 'versions'))).map((file) => join(dir, 'versions', file))]
    for (const file of files) {
      const saved = JSON.parse(await readFile(file, 'utf8'))
      if (saved.origin) delete saved.origin.pose
      for (const key of ['partCut', 'baseline', 'guideRule', 'appliedGuideHash', 'confirmNote']) delete saved[key]
      await writeFile(file, JSON.stringify(saved))
    }
  }
}

export async function tallCopy(name: string, { keepMotions = false } = {}) {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture(name, onboarding)
  const assets = join(fixture.library.root, 'assets')
  let assetId = ''
  for (const id of await readdir(assets)) {
    const metaPath = join(assets, id, 'meta.json')
    if (!existsSync(metaPath)) continue
    const meta = JSON.parse(await readFile(metaPath, 'utf8'))
    if (meta.name !== '톨') continue
    assetId = id
    if (keepMotions) break
    // No motion yet: the copy forgets its walk.
    await writeFile(metaPath, JSON.stringify({ ...meta, motions: {} }, null, 2))
    for (const stage of await readdir(join(assets, id, 'stages'))) {
      if (stage.startsWith('motion-')) await rm(join(assets, id, 'stages', stage), { recursive: true, force: true })
    }
  }
  if (!assetId) throw new Error('온보딩 라이브러리에 톨이 없습니다')
  const dir = join(fixture.library.root, '..')
  const bin = join(dir, 'bin')
  await mkdir(bin, { recursive: true })
  // One answer for the pose review (ok, note) and the picture review (requested, natural, summary, issues).
  const answer = { ok: true, note: '걷기로 읽힙니다.', requested: true, natural: true, summary: '걷기로 읽힙니다.', issues: [] }
  const pose = JSON.stringify({ message: JSON.stringify(answer), edits: [] })
  // Every AI the app may call is a stand-in, with its own empty account folder.
  for (const tool of ['codex', 'claude', 'agy']) {
    await writeFile(join(bin, tool), `#!/bin/sh\n${drawCuts}\nFAKE_PLAN='${pose}' exec node "${resolve('tests/fixtures/fake-cli.mjs')}" "$@"\n`)
    await chmod(join(bin, tool), 0o755)
    await mkdir(join(dir, `${tool}-account`), { recursive: true })
  }
  await writeTestSettings(fixture.userData, { agyDraw: false })
  const launch = { ...fixture.launch, env: { ...fixture.launch.env, PATH: `${bin}:${process.env.PATH ?? ''}`, CODEX_HOME: join(dir, 'codex-account'), CLAUDE_CONFIG_DIR: join(dir, 'claude-account'), QUIET_WINDOW: '1' } }
  const open = async (work: (page: Page, app: ElectronApplication) => Promise<void>, cwd?: string) => {
    const app = await electron.launch({ ...launch, cwd })
    try {
      const page = await app.firstWindow()
      page.setDefaultTimeout(10_000)
      await page.setViewportSize({ width: 1280, height: 720 })
      await page.evaluate(() => localStorage.setItem('aixel.runTool', 'codex'))
      await work(page, app)
    } finally {
      await app.close()
    }
  }
  return { fixture, assetId, open, launch }
}
