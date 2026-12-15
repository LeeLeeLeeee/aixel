import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { listBodyPlans, openBodyPlan } from '../../src/core/bodyPlanLibrary'
import { createLibrary, openLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { guideImage, initialFit, mannequinLayer } from '../../src/core/methods/pixel/mannequin'
import { blankImage, encodePng } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { createCharacter, openStage } from '../../src/core/stages'
import { pixelDocument } from '../../src/core/stages/pictures'
import { MANNEQUIN_STAGE } from '../../src/shared/mannequin'
import { fitWithin } from '../../src/shared/mannequinModel'
import { toStageScreen } from './stageScreen'

// M11f 끝난 상태를 앱에서: 사람이 네발에서 몸 틀을 시작해 꼬리 마디와 날개(막 포함)를 더하고, 사슬과 좌우 접기 조절값을
// 만들고, 잘못된 사슬은 글로 거절받고, 되돌리기와 다시 하기를 쓰고 확정한다. 그 틀로 만든 캐릭터는 모형 → 05 → 06을
// 앱에서 확정하고, 몸 틀 v2를 확정하면 모형 단계에 「몸 틀 v2가 있음」과 「새 판 받기」가 나오며, 「이 캐릭터용 몸 틀
// 만들기」로 사본에 옮긴다. 고르기와 편집 중 미리보기 자리는 1440과 900 창에서 그대로다. 라이브러리는 임시 폴더.
const pythonPath = process.env.AIXEL_TEST_PYTHON
test.skip(!pythonPath, 'AIXEL_TEST_PYTHON needs Pillow and NumPy')

test('L13 몸 틀 직접 편집: 네발에서 용, 05 → 06, 새 판 받기, 캐릭터용 사본', async () => {
  test.setTimeout(900_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-m11f-'))
  const shots = process.env.AIXEL_E2E_SHOTS
  if (shots) await mkdir(shots, { recursive: true })
  const shot = async (page: Page, name: string): Promise<void> => {
    if (shots) await page.screenshot({ path: join(shots, `m11f-${name}.png`) })
  }
  try {
    const root = join(temp, 'lib')
    await createLibrary(root, 'M11f 시험')
    const lib = await openLibrary(root)
    const original = (await listBodyPlans(lib)).items.find(({ label, builtIn }) => builtIn && label === '네발짐승')
    expect(original).toMatchObject({ version: 1 })
    await import('../../src/core/fsx').then(({ writeJsonAtomic }) => writeJsonAtomic(join(root, 'profiles', 'q.json'), {
      schemaVersion: 1, gameId: 'q', version: 1, view: 'top', camera: 'quarter', referenceHeight: 48, tileSize: null,
      palette: null, style: null, characters: [], items: []
    }))
    const userData = join(temp, 'user')
    await mkdir(userData)
    await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ workspaceOptOut: true, pythonPath, agyDraw: false }))
    // The test uses the generated pose sheet for drawing and fixed replies for review.
    const bin = join(temp, 'bin')
    await mkdir(bin)
    for (const [tool, result] of [
      ['codex', { ok: true, note: '시험 그림의 컷 순서를 확인했습니다.' }],
      ['claude', { requested: true, natural: true, summary: '시험 그림의 컷을 확인했습니다.', issues: [] }]
    ] as const) {
      const file = join(bin, tool)
      await writeFile(file, `#!/bin/sh
dir="$PWD"
read_dir=""
for arg in "$@"; do
  if [ "$read_dir" = "yes" ]; then dir="$arg"; read_dir=""; fi
  if [ "$arg" = "-C" ]; then read_dir="yes"; fi
done
if [ -f "$dir/reference-02-pose.png" ]; then
  mkdir -p "$dir/out"
  cp "$dir/reference-02-pose.png" "$dir/out/candidate-1.png" || exit 1
  echo '{"type":"turn.completed"}'
  exit 0
fi
FAKE_PLAN='${JSON.stringify({ message: JSON.stringify(result) })}' exec node "${resolve('tests/fixtures/fake-cli.mjs')}" "$@"
`)
      await chmod(file, 0o755)
    }
    const inherited = Object.entries(process.env).filter((entry): entry is [string, string] => entry[0] !== 'CLAUDE_CONFIG_DIR' && entry[1] !== undefined)
    const env = { ...Object.fromEntries(inherited), AIXEL_LIBRARY: root, PATH: `${bin}:${process.env.PATH ?? ''}` }
    const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      const status = page.locator('.bp-message')
      const tree = (label: string) => page.locator('.bp-tree .mq-part', { hasText: label }).first()
      const preview = page.locator('.bp-preview')
      let box: Awaited<ReturnType<typeof preview.boundingBox>> = null
      /** The previews never move while picking or editing (사용자 방침). */
      const still = async (): Promise<void> => expect(await preview.boundingBox()).toEqual(box)

      // 새 몸 틀 from the app's 네발.
      await page.getByRole('tab', { name: '몸 틀', exact: true }).click()
      const card = page.locator('.mannequin-card')
      await card.getByLabel('새 몸 틀의 시작').selectOption({ label: '네발짐승 1판' })
      await card.getByRole('button', { name: '복사해 새 몸 틀 만들기', exact: true }).click()
      await expect(page.locator('h1:visible')).toHaveText('몸 틀 · 편집기')
      await page.locator('#bp-label').fill('용')
      await page.locator('#bp-label').press('Enter')
      await expect(status).toHaveText('고침: 이름: 용')
      box = await preview.boundingBox()

      // M15c 리뷰 3: 직접 적기 takes what saving takes (a 체형 값 just above 0, new parts up to 5), and 「기본과 같게」
      // sends the value itself, not a rounded one. Six edits, then six undos put the value back.
      await page.locator('.bp-structure > summary').click()
      const body = page.getByRole('group', { name: /^체형 값 / }).first()
      const name = (await body.getAttribute('aria-label'))!.replace('체형 값 ', '')
      const was = await body.locator('.hint').innerText()
      const type = async (which: string, value: string): Promise<void> => {
        const chips = body.getByRole('group', { name: `${name} ${which}`, exact: true })
        await chips.getByRole('button', { name: '직접 적기' }).click()
        await chips.getByLabel(`${name} ${which} 직접 적기`).fill(value)
        await chips.getByLabel(`${name} ${which} 직접 적기`).press('Enter')
        await expect(status).toContainText(`고침: 체형 값: ${name}`)
      }
      const same = async (which: string): Promise<void> =>
        body.getByRole('group', { name: `${name} ${which}`, exact: true }).getByRole('button', { name: '기본과 같게' }).click()
      await type('최소', '0.003')
      await type('기본', '0.004')
      await same('최대')
      await expect(body.locator('.hint')).toHaveText(`${name} · 0.003–0.004 · 기본 0.004`)
      await type('최대', '3')
      await type('기본', '0.487')
      await same('최소')
      await expect(body.locator('.hint')).toHaveText(`${name} · 0.487–3 · 기본 0.487`)
      for (let n = 0; n < 6; n++) {
        await button('되돌리기').click()
        await expect(status).toContainText('되돌림: 체형 값')
      }
      await expect(body.locator('.hint')).toHaveText(was)
      const lengthChips = page.getByRole('group', { name: '새 부위 길이', exact: true })
      await lengthChips.getByRole('button', { name: '직접 적기' }).click()
      await lengthChips.getByLabel('새 부위 길이 직접 적기').fill('4.5')
      await lengthChips.getByLabel('새 부위 길이 직접 적기').press('Enter')
      await expect(lengthChips).toContainText('몸 키의 4.5')
      await lengthChips.getByRole('button', { name: '직접 적기' }).click()
      await lengthChips.getByLabel('새 부위 길이 직접 적기').fill('5.5')
      await lengthChips.getByLabel('새 부위 길이 직접 적기').press('Enter')
      await expect(lengthChips).toContainText('0 초과, 5 이하')

      const addPart = async (parent: string, p: { id: string; label: string; shape?: string; kind: string; length: string; thick: string; way: string; attach: string; pair?: boolean; bind?: string }): Promise<void> => {
        await tree(parent).click()
        await still()
        const form = page.getByRole('group', { name: '부위 더하기' })
        // U5: the English id is folded under 「영문 이름」; the screen shows the name.
        if (!await form.getByLabel('새 부위 id', { exact: true }).isVisible()) await form.locator('.bp-ids summary').click()
        await form.getByLabel('새 부위 id', { exact: true }).fill(p.id)
        await form.getByLabel('새 부위 이름', { exact: true }).fill(p.label)
        await form.getByLabel('새 부위 모양', { exact: true }).selectOption({ label: p.shape ?? '캡슐' })
        await form.getByLabel('새 부위 관절 종류', { exact: true }).selectOption({ label: p.kind })
        // M15c: exact sizes go in after 「직접 적기」; 붙는 자리 is the point on the parent (keys: Home, then 0.05 a press).
        for (const [label, value] of [['새 부위 길이', p.length], ['새 부위 굵기', p.thick]] as const) {
          const chips = form.getByRole('group', { name: label, exact: true })
          await chips.getByRole('button', { name: '직접 적기' }).click()
          await chips.getByLabel(`${label} 직접 적기`).fill(value)
          await chips.getByLabel(`${label} 직접 적기`).press('Enter')
          await expect(chips).toContainText(`몸 키의 ${Number(value)}`)
        }
        await form.getByLabel('새 부위 뻗는 방향', { exact: true }).selectOption({ label: p.way })
        const attach = page.getByRole('slider', { name: '새 부위 붙는 자리' })
        await attach.focus()
        await page.keyboard.press('Home')
        for (let n = 0; n < Math.round(Number(p.attach) / 0.05); n++) await page.keyboard.press('ArrowRight')
        await expect(attach).toHaveAttribute('aria-valuenow', String(Number(p.attach)))
        await form.getByLabel('새 부위 길이 묶기', { exact: true }).selectOption({ label: p.bind ?? '묶지 않음' })
        await form.getByLabel('새 부위 좌우 짝', { exact: true }).setChecked(p.pair === true)
        await form.getByRole('button', { name: '부위 더하기' }).click()
        await expect(status).toHaveText(`고침: 부위 더하기: ${p.label}${p.pair ? ' (좌우)' : ''}`)
        await still()
      }
      const makeChain = async (c: { kind: string; name: string; parts: string[]; web?: string[]; spread?: string; pair?: boolean }): Promise<void> => {
        const form = page.getByRole('group', { name: '사슬', exact: true })
        await form.getByLabel('사슬 종류', { exact: true }).selectOption({ label: c.kind })
        if (!await form.getByLabel('사슬 이름', { exact: true }).isVisible()) await form.locator('.bp-ids summary').click()
        await form.getByLabel('사슬 이름', { exact: true }).fill(c.name)
        if (c.spread) await form.getByLabel('사슬 나누기', { exact: true }).selectOption({ label: c.spread })
        await form.getByLabel('사슬 좌우 짝', { exact: true }).setChecked(c.pair === true)
        for (const part of c.parts) await form.getByLabel(`사슬 부위 ${part}`, { exact: true }).check()
        for (const part of c.web ?? []) await form.getByLabel(`날개 막 ${part}`, { exact: true }).check()
        await form.getByRole('button', { name: '사슬 만들기' }).click()
      }

      // 꼬리 마디 둘, 꼬리 사슬. The first change writes the app's 네발 out as parts.
      await addPart('꼬리 3', { id: 'tail_4', label: '꼬리 4', kind: '척추', length: '0.2', thick: '0.05', way: '뒤', attach: '1', bind: '꼬리 길이' })
      await addPart('꼬리 4', { id: 'tail_5', label: '꼬리 5', kind: '척추', length: '0.18', thick: '0.04', way: '뒤', attach: '1', bind: '꼬리 길이' })
      // 잘못된 사슬: refused in words, nothing changes.
      await makeChain({ kind: '두 마디', name: 'bad', parts: ['가슴', '꼬리 1'] })
      await expect(status).toHaveText('사슬을 만들 수 없습니다: 두 마디 사슬은 부모와 자식인 두 부위입니다: 가슴, 꼬리 1')
      await page.getByRole('group', { name: '사슬 부위' }).getByLabel('사슬 부위 가슴', { exact: true }).uncheck()
      await page.getByRole('group', { name: '사슬 부위' }).getByLabel('사슬 부위 꼬리 1', { exact: true }).uncheck()
      await makeChain({ kind: '여러 마디', name: 'tail', parts: [], spread: '고르게' })
      await expect(status).toHaveText('사슬을 만들 수 없습니다: 여러 마디 사슬에 넣을 부위를 골라 주세요')
      await makeChain({ kind: '여러 마디', name: 'tail', parts: ['꼬리 1', '꼬리 2', '꼬리 3', '꼬리 4', '꼬리 5'], spread: '끝으로 갈수록 크게' })
      await expect(status).toHaveText('고침: 사슬 만들기: 여러 마디 꼬리')

      // 날개: two segments and a web on each side, one wing chain for both.
      await addPart('가슴', { id: 'wing_l_1', label: '날개 1', kind: '날개 뿌리', length: '0.45', thick: '0.06', way: '옆', attach: '0.6', pair: true })
      await addPart('날개 1', { id: 'wing_l_2', label: '날개 2', kind: '굽힘', length: '0.5', thick: '0.05', way: '옆', attach: '1', pair: true })
      await addPart('날개 1', { id: 'wing_l_web', label: '날개 막', shape: '납작 모양', kind: '고정', length: '0.8', thick: '0.4', way: '옆', attach: '0.2', pair: true })
      await makeChain({ kind: '날개', name: 'wing_l', parts: ['날개 1', '날개 2'], web: ['날개 막'], pair: true })
      await expect(status).toHaveText('고침: 사슬 만들기: 날개 왼 날개')

      // 조절값: the pose shown (날개 1 젖히기, 날개 2 접기) saved as 1, both sides.
      await tree('날개 1').click()
      // M15c: an angle is turned on the 4× guide (drag, or the arrow keys: 1°, Shift 15°); its value reads as words.
      const setAngle = async (label: string, value: number): Promise<void> => {
        const controls = page.getByRole('group', { name: '조절값' })
        await controls.getByRole('button', { name: `${label} 돌리기` }).click()
        const shown = controls.locator('.bp-angle-value', { hasText: label })
        const now = Number(/(-?\d+)°/.exec(await shown.innerText())?.[1])
        await page.getByLabel('가이드 4배').focus()
        let left = value - now
        while (Math.abs(left) >= 15) {
          await page.keyboard.press(left > 0 ? 'Shift+ArrowRight' : 'Shift+ArrowLeft')
          left -= Math.sign(left) * 15
        }
        for (; left !== 0; left -= Math.sign(left)) await page.keyboard.press(left > 0 ? 'ArrowRight' : 'ArrowLeft')
        await expect(shown).toHaveText(`${label} ${value}°`)
      }
      await setAngle('앞으로 젖히기', -40)
      await tree('날개 2').click()
      await setAngle('접기', 120)
      await expect(page.getByLabel('시험 자세')).toHaveValue('custom')
      await still()
      await shot(page, '01-pose-1440')
      const controls = page.getByRole('group', { name: '조절값' })
      await controls.locator('.bp-ids summary').click()
      await controls.getByLabel('조절값 id', { exact: true }).fill('wing_fold')
      await controls.getByLabel('조절값 이름', { exact: true }).fill('날개 접기')
      await controls.getByLabel('조절값 좌우 짝', { exact: true }).check()
      await controls.getByRole('button', { name: '지금 자세를 조절값으로' }).click()
      await expect(status).toHaveText('고침: 조절값 만들기: 날개 접기 (2각도, 좌우)')
      await expect(controls).toContainText('날개 접기 (좌우) · 날개 1 앞으로 젖히기 -40°, 날개 2 접기 120°')

      // 되돌리기, 다시 하기: one step each, in words.
      await button('되돌리기').click()
      await expect(status).toHaveText('되돌림: 조절값 만들기: 날개 접기 (2각도, 좌우)')
      await expect(controls).not.toContainText('날개 1 앞으로 젖히기 -40°')
      await button('다시 하기').click()
      await expect(status).toHaveText('다시 함: 조절값 만들기: 날개 접기 (2각도, 좌우)')

      // 시험 자세: 서기, every chain bent all the way, each control at 1; 1× and 4× in the same place.
      const tests = page.getByLabel('시험 자세')
      await expect(tests.locator('option')).toHaveText(['서기', '왼 앞다리 끝까지 굽히기', '오른 앞다리 끝까지 굽히기', '왼 뒷다리 끝까지 굽히기', '오른 뒷다리 끝까지 굽히기', '꼬리 끝까지 굽히기', '왼 날개 끝까지 굽히기', '오른 날개 끝까지 굽히기', '왼 날개 접기 1', '오른 날개 접기 1', '꼬리 휨 1', '직접 잡은 자세'])
      // 리뷰 2: the tail chain's 휨 is listed with the controls, made from its 나누기.
      await expect(controls).toContainText('꼬리 휨 −1–1 · 사슬 꼬리의 나누기로 만듦')
      for (const label of ['서기', '꼬리 끝까지 굽히기', '왼 날개 끝까지 굽히기', '왼 날개 접기 1', '꼬리 휨 1']) {
        await tests.selectOption({ label })
        await still()
        await shot(page, `02-test-${label.replace(/ /g, '-')}`)
      }
      await expect(page.locator('.bp-tree')).toContainText('부위 19개 · 좌우 합쳐 28개')
      // 리뷰 9: a long status line scrolls in its own place.
      const rename = async (label: string): Promise<void> => {
        await page.locator('#bp-label').fill(label)
        await page.locator('#bp-label').press('Enter')
        await expect(status).toContainText(`고침: 이름: ${label.slice(0, 20)}`)
        await still()
      }
      const long = '아주 긴 몸 틀 이름 '.repeat(18).trim()
      await rename(long)
      await shot(page, '02-long-name-1440')
      await rename('용')
      await button('판 확정').click()
      await expect(page.locator('.ed-state')).toHaveText('이미 확정한 판입니다.')
      await expect(status).toHaveText('1판 확정')
      await shot(page, '03-confirmed-1440')
      await page.setViewportSize({ width: 900, height: 700 })
      box = await preview.boundingBox()
      for (const label of ['가슴', '날개 막', '꼬리 5']) {
        await tree(label).click()
        await still()
      }
      await tests.selectOption({ label: '왼 날개 끝까지 굽히기' })
      await still()
      await rename(long)
      await shot(page, '04-long-name-900')
      await rename('용')
      await expect(page.locator('.ed-state')).toHaveText('이미 확정한 판입니다.')
      await shot(page, '04-editor-900')
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.locator('.ed-crumb-link').click()

      // 그 틀로 캐릭터: 04 = the model's own guide (quality not judged), the 모형 fitted; 확정, 05, 06 in the app.
      const planId = (await readdir(join(root, 'mannequin', 'bodies')))[0]
      const ref = { template: planId, templateVersion: 1 }
      const { asset } = await createCharacter(root, { name: '용 시험', request: '용', gameId: 'q', partRig: 'custom', bodyPlan: { id: planId, version: 1 }, mannequin: true, directionSet: 'quarter' })
      const SIZE = 128
      const base = { ...initialFit(ref, { azimuth: 315, elevation: 30 }, blankImage(SIZE, SIZE)), rest: { 'wing_l_1.flap': 60, 'wing_r_1.flap': 60 } }
      const fit = { ...base, ...fitWithin(base, { left: 10, top: 14, right: SIZE - 11, bottom: SIZE - 9 }) }
      const picture = guideImage(fit, fit.rest, SIZE, SIZE, { joints: false })
      const colors = new Set<string>()
      for (let i = 0; i < picture.data.length; i += 4) if (picture.data[i + 3]) colors.add(`#${[0, 1, 2].map((c) => picture.data[i + c].toString(16).padStart(2, '0')).join('')}`)
      const touch = new StageStore<PixelDocument>(asset, '04-touch')
      await touch.createDraft(pixelDocument(SIZE, SIZE, [...colors], await asset.blobs.put(encodePng(picture), 'png')), 'human', { inputs: [], startedFrom: null })
      await touch.commitVersion('human')
      await openStage({ root, assetId: asset.meta.assetId, stageId: MANNEQUIN_STAGE })
      const model = new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE)
      const draft = await model.readDraft()
      const found = mannequinLayer(draft.document)!
      await model.saveEdit({ author: 'human', reason: '자세', baseHash: documentHash(draft.document), changes: [{ type: 'value', path: ['layers', found.index, 'mannequin'], before: found.layer.mannequin as never, after: fit as never }] })
      const dragon = await openBodyPlan(lib, planId)
      expect(dragon.from).toEqual({ id: original!.id, version: 1 })
      expect(dragon.draft.parts).toContainEqual(expect.objectContaining({ id: 'wing_l_web', label: '날개 막', pair: true }))

      await page.reload()
      await button('용 시험').click()
      await toStageScreen(page, '모형')
      await button('모형 맞추기').click()
      await expect(page.locator('h1:visible')).toHaveText('모형 맞추기')
      await expect(page.locator('.mq-parts')).toContainText('왼 날개 막')
      await expect(page.getByRole('group', { name: '몸 틀', exact: true })).toContainText('용 1판 · 최신 판')
      await expect(button('판 확정')).toBeEnabled({ timeout: 15_000 })
      await button('판 확정').click()
      await expect(page.locator('.ed-state')).toHaveText('이미 확정한 판입니다.')
      await button('단계 화면으로').click()
      for (const title of ['관절', '부위']) {
        await page.locator(`.strip-box[title="${title}"]`).click()
        await expect(page.locator('.stage-title h1')).toHaveText(title)
        await button('실행').click()
        await expect(button('받기')).toBeEnabled({ timeout: 180_000 })
        await button('받기').click()
        await expect(button('1판으로 확정')).toBeEnabled({ timeout: 30_000 })
        if (title === '관절') {
          const joints = (await new StageStore<PixelDocument>(asset, '05-joints').readDraft()).document
          const rig = joints.layers.find((layer) => layer.kind === 'rig-part')
          const slot = rig?.skeleton?.slots?.find(({ id }) => id === 'wing_l_web')
          expect(slot).toBeDefined()
          const pivot = rig?.skeleton?.bones.find(({ id }) => id === slot?.bone)?.pivot
          if (!pivot) throw new Error('왼 날개 막 관절을 찾을 수 없습니다.')
          await button('직접 고치기').click()
          const hit = page.locator('.ed-hit')
          await expect(hit).toBeVisible()
          const box = await hit.boundingBox()
          if (!box) throw new Error('관절 편집기의 그림이 보이지 않습니다.')
          const zoom = Number.parseInt(await page.locator('.ed-zoom span').innerText(), 10)
          await page.mouse.move(box.x + (pivot.x + 0.5) * zoom, box.y + (pivot.y + 0.5) * zoom)
          const jointName = page.locator('.ed-joint-name')
          await expect(jointName).toHaveText('왼 날개 막 뿌리')
          await shot(page, '05-wing-web-joint')
          await button('단계 화면으로').click()
        }
        if (title === '부위') {
          const parts = new StageStore<PixelDocument>(asset, '06-parts')
          await button('직접 고치기').click()
          const handle = page.locator('.ed-rig-handle-anchor')
          await expect(handle).toBeVisible()
          const original = (await parts.readDraft()).document
          const rig = original.layers.find((layer) => layer.kind === 'rig-part')
          if (!rig || rig.kind !== 'rig-part') throw new Error('no rig layer')
          expect(rig.parts.some(({ id }) => id === 'wing_l_web')).toBe(true)
          await expect(page.locator('.ed-rig-row').filter({ has: page.getByText(/^(왼 날개 막|wing l web)$/) })).toHaveCount(1)
          const part = rig.parts[0]
          await page.locator('.ed-rig-row').filter({ has: page.getByText(part.name, { exact: true }) }).click()
          await expect(handle).toHaveAttribute('aria-label', `${part.name} 붙는 점 끌기`)
          const bounds = await handle.boundingBox()
          if (!bounds) throw new Error('no anchor handle')
          const zoom = Number((await page.locator('.ed-zoom span').innerText()).replace('배', ''))
          const dx = part.anchor.x < original.width - 1 ? 1 : -1
          await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
          await page.mouse.down()
          await page.mouse.move(bounds.x + bounds.width / 2 + dx * zoom, bounds.y + bounds.height / 2, { steps: 4 })
          await page.mouse.up()
          await expect.poll(async () => {
            const layer = (await parts.readDraft()).document.layers.find((item) => item.kind === 'rig-part')
            return layer?.kind === 'rig-part' ? layer.parts.find((item) => item.id === part.id)?.anchor : null
          }).toEqual({ x: part.anchor.x + dx, y: part.anchor.y })
          await page.locator('.ed-history-btns').getByRole('button', { name: '되돌리기' }).click()
          await expect.poll(async () => documentHash((await parts.readDraft()).document)).toBe(documentHash(original))
          await button('단계 화면으로').click()
        }
        await expect(button('1판으로 확정')).toBeEnabled({ timeout: 30_000 })
        await shot(page, `05-${title.replace(' ', '-')}`)
        await button('1판으로 확정').click()
        await expect(page.locator(`.strip-box[title="${title}"]`)).toContainText('1판 확정')
      }

      await page.locator('.crumb-link', { hasText: '라이브러리' }).first().click()
      // With AIXEL_E2E_M11F_MOTION, at least one dragon motion must open a built cut in the editor.
      // Later review and export steps record where they stop.
      if (process.env.AIXEL_E2E_M11F_MOTION) {
        const evidence: Record<string, string> = {}
        const note = async (): Promise<void> => { if (shots) await writeFile(join(shots, 'm11f-motion-evidence.json'), JSON.stringify(evidence, null, 2)) }
        const made: string[] = []
        for (const clip of ['걷기', '날갯짓']) {
          try {
            await page.getByRole('tab', { name: '몸 틀', exact: true }).click()
            await page.getByLabel('기본 동작', { exact: true }).selectOption({ label: `용 ${clip}` }, { timeout: 6000 })
            await button('복사해 새 동작 만들기').click()
            await expect(button('판 확정')).toBeEnabled({ timeout: 12000 })
            await shot(page, `08-model-motion-${clip}`)
            await button('판 확정').click()
            await expect(page.locator('.ed-state')).toHaveText('확정한 1판')
            await page.locator('.ed-crumb-link').click()
            made.push(clip)
            evidence[`모형 동작/${clip}`] = '모형 동작 v1 확정'
          } catch (error) {
            evidence[`모형 동작/${clip}`] = `${String(error)}\n${await page.locator('body').innerText()}`
            await shot(page, `08-model-motion-blocked-${clip}`)
            if (await page.locator('.ed-crumb-link').count()) await page.locator('.ed-crumb-link').click()
          }
          await note()
        }
        await button('용 시험').click()
        await button('동작').first().click()
        const picker = page.getByRole('region', { name: '기본 동작으로 만들기' })
        const pickTab = page.getByRole('navigation', { name: '동작 목록' }).getByRole('button', { name: '동작 더 만들기', exact: true })
        let openedCut = false
        for (const clip of made) {
          const title = `동작/${clip}`
          try {
            if ((await pickTab.getAttribute('aria-expanded')) === 'false') await pickTab.click()
            await expect(pickTab).toHaveAttribute('aria-expanded', 'true')
            await picker.getByRole('option', { name: new RegExp(`^${clip}\\s+(기본 동작 이 몸의 동작|내 동작)`) }).click()
            await picker.getByLabel('만들 동작 이름').fill(clip)
            await picker.getByRole('checkbox', { name: '자동 정리 안 함' }).check()
            await button('이 캐릭터에 만들기').click()
            if ((await pickTab.getAttribute('aria-expanded')) === 'false') await pickTab.click()
            const job = picker.locator('.pick-job', { has: page.locator('strong').getByText(clip, { exact: true }) })
            await expect(job.locator(':scope > .hint').first()).toHaveText(/ · (모든 방향 완료|멈춤|남은 방향 있음)$/, { timeout: 90_000 })
            await job.getByRole('button', { name: /^기준 방향 · / }).click()
            const plan = page.getByRole('heading', { name: '컷 계획' })
            const edit = button('편집기에서 손질')
            await expect(plan.or(edit).first()).toBeVisible({ timeout: 60_000 })
            await shot(page, `09-plan-${clip}`)
            const blocks = await page.getByRole('list', { name: '계획 검사에서 막힌 곳' }).locator('li').allTextContents()
            if (blocks.length) {
              evidence[title] = `계획 검사에서 막힘 · ${blocks.join(' | ')}`
              continue
            }
            if (!(await edit.isVisible())) {
              await button('동작 만들기').click()
              await expect(button('받기')).toBeEnabled({ timeout: 20000 })
              await button('받기').click()
            }
            await expect(edit).toBeVisible()
            if (!openedCut) {
              await edit.click()
              const back = button('동작으로 돌아가기')
              await expect(back).toBeVisible()
              await expect(page.getByText('편집 중인 컷 · 1', { exact: true })).toBeVisible()
              await expect(page.locator('.ed-tl-cut-head').getByText('그림', { exact: true })).toBeVisible()
              openedCut = true
              await back.click()
            }
            const short = page.getByRole('region', { name: '꺾여서 다시 그릴 부위' })
            if (await short.count()) {
              const more = short.getByRole('button', { name: '더 보기' })
              await more.click()
              const attach = short.getByRole('button', { name: '모양 붙여 다시 만들기', exact: true })
              if (await attach.isEnabled()) {
                await attach.click()
                await expect(page.locator('.motion-status')).toContainText('새 모양을 붙여 그 컷들을 다시 지었습니다.', { timeout: 20000 })
              }
              await more.click()
            }
            const review = page.locator('.motion-card').filter({ has: page.getByRole('heading', { name: '그림 검토', exact: true }) })
            const issues = review.locator('.hint-warn + .motion-rig-issues li')
            await review.getByRole('button', { name: /에게 검토 요청$/ }).click()
            const confirm = button('동작 확정')
            await expect.poll(async () => await confirm.isEnabled() || await issues.count() > 0, { timeout: 20_000 }).toBe(true)
            await shot(page, `10-built-${clip}`)
            const rigFailures = await issues.allTextContents()
            if (rigFailures.length) {
              evidence[title] = `그림 검사에서 막힘 · ${rigFailures.length}건\n${rigFailures.join('\n')}`
              continue
            }
            await confirm.click()
            await expect(page.locator('.motion-status')).toContainText('1판을 확정했습니다.')
            await button('게임에 보내기').click()
            await expect(page.locator('.motion-status')).toContainText('내보내기 폴더에 썼습니다.')
            evidence[title] = '동작 v1 확정 · 묶음 보냄'
          } catch (error) {
            evidence[title] = `흐름 중단 · ${String(error)}\n${await page.locator('body').innerText()}`
            await shot(page, `10-blocked-${clip}`)
          } finally {
            await note()
          }
        }
        expect(openedCut, JSON.stringify(evidence, null, 2)).toBe(true)
        await page.locator('.crumb-link', { hasText: '라이브러리' }).first().click()
      }

      // 몸 틀 v2: 꼬리 5 미끄러짐, confirmed; the character keeps v1 until 「새 판 받기」.
      await page.getByRole('tab', { name: '몸 틀', exact: true }).click()
      await card.locator('.mannequin-row', { hasText: '용' }).first().getByRole('button').click()
      await expect(page.locator('h1:visible')).toHaveText('몸 틀 · 편집기')
      await expect(page.locator('.bp-previews')).toContainText('용 시험 1판')
      await tree('꼬리 5').click()
      await page.locator('.bp-structure > summary').click()
      await page.getByLabel('닿는 곳').selectOption({ label: '미끄러짐' })
      await expect(status).toHaveText('고침: 닿는 곳: 꼬리 5 미끄러짐')
      await button('판 확정').click()
      await expect(status).toHaveText('2판 확정')
      const revised = await openBodyPlan(lib, planId)
      expect(revised.version).toBe(2)
      await page.locator('.ed-crumb-link').click()
      await button('용 시험').click()
      await toStageScreen(page, '모형')
      await button('모형 맞추기').click()
      // U6: the panel shows the active plan and lets the user take the new version.
      const panelPlan = page.getByRole('group', { name: '몸 틀', exact: true })
      const more = page.getByRole('button', { name: /^더 보기/ })
      const planGroup = page.getByRole('group', { name: '몸 틀 바꾸기' })
      await expect(panelPlan).toContainText('용 1판 · 몸 틀 2판 있음')
      const takePlan = panelPlan.getByRole('button', { name: '새 판 받기', exact: true })
      await expect(takePlan).toBeEnabled()
      await shot(page, '06-model-newer')
      await takePlan.click()
      await expect(panelPlan).toContainText('몸 틀 바꿈 · 확정하면 관절·부위 다시 확인')
      await expect(panelPlan).toContainText('용 2판 · 최신 판')
      // 리뷰 1: 새 판 받기 is one undo step of the 모형 draft; the character moves when the 모형 is confirmed.
      await button('되돌리기').click()
      await expect(panelPlan).toContainText('용 1판 · 몸 틀 2판 있음')
      await button('다시 하기').click()
      await expect(panelPlan).toContainText('용 2판 · 최신 판')
      await more.click()
      await planGroup.getByRole('button', { name: '이 캐릭터용 몸 틀 만들기' }).click()
      await expect(panelPlan).toContainText('용 시험 몸 1판')
      await expect(panelPlan).toContainText('이 캐릭터용 몸 틀 만듦 · 몸 틀 열기 → 판 확정 → 새 판 받기')
      await expect(page.locator('.mq-parts')).toContainText('왼 날개 막')
      await expect(button('판 확정')).toBeEnabled({ timeout: 15_000 })
      await button('판 확정').click()
      await expect(page.locator('.ed-state')).toHaveText('이미 확정한 판입니다.')
      await shot(page, '07-model-own-plan')
      await more.click()
      await planGroup.getByRole('button', { name: '몸 틀 열기' }).click()
      await expect(page.locator('h1:visible')).toHaveText('몸 틀 · 편집기')
      await expect(page.locator('.bp-previews')).toContainText('용 시험 1판')
      expect((await openBodyPlan(lib, planId)).hash).toBe(revised.hash)
      expect((await listBodyPlans(lib)).items.find(({ id }) => id === original!.id)).toEqual(original)
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
