import { _electron as electron, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { appendFile, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { registerBuiltinMethods } from '../../src/core/methods'
import { prepareFakeAi, prepareTaskFixture, writeTestSettings } from './taskFixture'

export { onboarding, tolId } from './taskFixture'
export const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' })
export const tab = (page: Page, name: string | RegExp) => page.getByRole('tab', { name, exact: typeof name === 'string' })
export const rows = (page: Page) => page.locator('tr.asset-row')

export async function chooseFile(app: ElectronApplication, path?: string) {
  await app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => file ? { canceled: false, filePaths: [file] } : { canceled: true, filePaths: [] }
  }, path)
}

export async function lnFixture(name: string, source?: string, { drawPose = false } = {}) {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture(name, source)
  const dir = dirname(fixture.library.root)
  const userData = join(dir, 'user')
  const calls = join(dir, 'cli.jsonl')
  const settings = (data: object = {}) => writeTestSettings(userData, { agyDraw: false, ...data })
  try {
    await settings()
    const ai = await prepareFakeAi(dir)
    const cli = join(dir, 'record-cli.mjs')
    await writeFile(cli, [
      "import { appendFile } from 'node:fs/promises'",
      "const args = process.argv.slice(2)",
      "const codex = args[0] === 'exec'",
      "const account = codex ? process.env.CODEX_HOME : process.env.CLAUDE_CONFIG_DIR",
      "if (codex || args.includes('-p')) await appendFile(process.env.W74_CALLS, JSON.stringify({ codex, account, args }) + '\\n')",
      ...(drawPose ? [
        "const { existsSync } = await import('node:fs')",
        "const dir = codex && args.includes('-C') ? args[args.indexOf('-C') + 1] : process.cwd()",
        "const { join } = await import('node:path')",
        "const pose = join(dir, 'reference-02-pose.png')",
        "if (existsSync(pose)) {",
        "  const { mkdir, copyFile } = await import('node:fs/promises')",
        "  const out = join(dir, 'out')",
        "  await mkdir(out, { recursive: true })",
        "  await copyFile(pose, join(out, 'candidate-1.png'))",
        "  console.log(JSON.stringify({ type: 'turn.completed' }))",
        "  process.exit(0)",
        "}"
      ] : []),
      "const plan = JSON.parse(process.env.FAKE_PLAN)",
      "if (plan.holdFile) {",
      "  const { existsSync } = await import('node:fs')",
      "  while (!existsSync(plan.holdFile)) await new Promise(resolve => setTimeout(resolve, 25))",
      "}",
      "if (plan.noEnd) process.exit(0)",
      "if (plan.exitCode) process.exit(plan.exitCode)",
      "if (plan.designFiles) {",
      "  const { copyFile } = await import('node:fs/promises')",
      "  for (const [i, file] of plan.designFiles.entries()) await copyFile(file, 'out/candidate-' + (i + 1) + '.png')",
      "  if (plan.codexEvents) await import(process.env.W74_REAL_FAKE_CLI)",
      "  else console.log(JSON.stringify({ type: 'turn.completed' }))",
      "} else await import(process.env.W74_REAL_FAKE_CLI)"
    ].join('\n'))
    await appendFile(calls, '')
    const launch = { ...fixture.launch, env: { ...fixture.launch.env, ...ai.env, W74_CALLS: calls, W74_REAL_FAKE_CLI: resolve('tests/fixtures/fake-cli.mjs'), AIXEL_FAKE_CLI: cli } }
    return {
      ...fixture, dir, settings, ai,
      calls: async () => (await readFile(calls, 'utf8')).trim().split('\n').filter(Boolean).map((line) => JSON.parse(line) as { codex: boolean; account: string; args: string[] }),
      async run(work: (page: Page, app: ElectronApplication) => Promise<void>, width = 1440) {
        const app = await electron.launch(launch)
        try {
          const page = await app.firstWindow()
          page.setDefaultTimeout(8_000)
          await page.setViewportSize({ width, height: 900 })
          await work(page, app)
        } finally {
          await app.close()
        }
      }
    }
  } catch (error) {
    await fixture.dispose()
    throw error
  }
}

export async function backToLibrary(page: Page) {
  await button(page, '라이브러리').click()
  await expect(page.locator('.lib-main')).toBeVisible()
}

export async function expectHitHeight(control: Locator) {
  await expect(control).toBeVisible()
  expect((await control.boundingBox())?.height).toBeGreaterThanOrEqual(36)
}
