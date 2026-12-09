import { _electron as electron, expect, test } from '@playwright/test'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { PIXEL_SCHEMA_VERSION, type PixelDocument } from '../../src/core/methods/pixel/document'
import { addFrame } from '../../src/core/methods/pixel/frameChanges'
import type { RigFolderPart } from '../../src/core/methods/pixel/rigFolder'
import { readRigFolder } from '../../src/core/methods/pixel/rigFolderIo'
import { documentHash, StageStore } from '../../src/core/stage'
import { versionRef } from '../../src/core/stages/state'
import { pixelDocument } from '../../src/core/stages/pictures'
import { withFlips } from '../../src/shared/rig'

const MOUSE = resolve('python/tests/fixtures/mouse_2')
const shots = process.env.AIXEL_E2E_SHOTS

// M19b review 1: with the parts and direction reviews off, their request buttons stay off while the setting is read.
test('M19b: 검사 설정을 읽는 동안 꺼 둔 AI 검토 버튼도 꺼 둠', async () => {
  test.setTimeout(120_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'm19b-review-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const a = await importPicture(lib, join(MOUSE, 'base.png'), { name: '대상' })
    const metaFile = join(lib.root, 'assets', a.assetId, 'meta.json')
    await writeFile(metaFile, JSON.stringify({ ...JSON.parse(await readFile(metaFile, 'utf8')), partRig: 'quadruped', directionSet: 'quarter' }))
    const asset = await openAsset(lib, a.assetId)
    await writeFile(join(asset.dir, 'check-settings.json'), JSON.stringify({ schemaVersion: 1, off: ['look', 'directions'] }))
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    await touch.commitVersion('human')
    const first = (await touch.readDraft()).document
    const firstLayer = first.layers[0]
    const cel = firstLayer.kind === 'pixel' ? firstLayer.cels[first.frames[0].id] : undefined
    if (!cel) throw new Error('no cel')
    await touch.applyEdit({ author:'tool:test', reason:'two cuts', baseHash:documentHash(first), changes:addFrame(first,{ durationMs:100,cels:{[firstLayer.id]:{image:cel.image,x:cel.x,y:cel.y}}}).changes })
    const doc = (await touch.readDraft()).document
    const hash = documentHash(doc)
    const row = (id: string, label: string, level: string, cells: {x:number,y:number}[]) => ({ id,label,level,ok:level==='block',text:label,amount:`${cells.length}칸`,cells,cellCount:cells.length,frameId:doc.frames[0].id,candidateId:null,proposalId:null })
    await mkdir(join(touch.dir,'checks'),{recursive:true})
    await writeFile(join(touch.dir,'checks',`${hash}.json`),JSON.stringify({ documentHash:hash,proposals:[],checks:[row('clusters','색 덩어리','notice',[{x:12,y:12}]),row('density','원본 격자','notice',[{x:20,y:20}]),row('padding','투명 여백','block',[])] }))
    const rig = JSON.parse(await readFile(join(MOUSE,'rig.json'),'utf8'))
    const parts: Record<string,RigFolderPart> = {}
    for (const f of await readdir(join(MOUSE,'parts'))) parts[f.replace(/\.json$/,'')] = JSON.parse(await readFile(join(MOUSE,'parts',f),'utf8'))
    const { layer } = await readRigFolder({rig,parts},{blobs:asset.blobs},{layerId:'rig',frameId:'f1'})
    const rigDoc: PixelDocument = {schemaVersion:PIXEL_SCHEMA_VERSION,width:rig.canvas[0],height:rig.canvas[1],palette:doc.palette,frames:[{id:'f1',durationMs:100}],tags:[],layers:[layer]}
    const joints = new StageStore<PixelDocument>(asset,'05-joints')
    await joints.createDraft(rigDoc,'tool:test')
    const five = await joints.commitVersion('human')
    const six = new StageStore<PixelDocument>(asset,'06-parts')
    await six.createDraft(rigDoc,'tool:test')
    const sixV = await six.commitVersion('human',[versionRef(asset,five)])
    const dirDoc = pixelDocument(doc.width,doc.height,doc.palette)
    dirDoc.frames = [{id:'dir-ne',durationMs:100}]
    dirDoc.layers = [{id:'generated-directions',kind:'pixel',visible:true,name:'방향 그림',cels:{'dir-ne':{image:await asset.blobs.put(await readFile(join(MOUSE,'base.png')),'png'),x:0,y:0,z:0}}}]
    dirDoc.directions = withFlips({set:'quarter',base:'se',drawn:{ne:'dir-ne'},flip:{}})
    await new StageStore<PixelDocument>(asset,'07-directions').createDraft(dirDoc,'human',{inputs:[versionRef(asset,sixV)],startedFrom:null})
    const userData = join(temp,'user')
    await mkdir(userData)
    const app = await electron.launch({args:['.',`--user-data-dir=${userData}`],env:{...process.env,AIXEL_LIBRARY:lib.root}})
    try {
      const page = await app.firstWindow()
      page.setDefaultTimeout(10_000)
      await page.setViewportSize({width:1440,height:900})
      // A slow settings read, and AI run requests recorded instead of started.
      const patched = await app.evaluate(({ipcMain}) => {
        const map = (ipcMain as unknown as {_invokeHandlers:Map<string,(...args:unknown[])=>unknown>})._invokeHandlers
        const original = map.get('stages:check-settings')
        if (!original) return false
        const state = globalThis as unknown as { m19bReviewRequests: unknown[] }
        state.m19bReviewRequests = []
        ipcMain.removeHandler('runs:start')
        ipcMain.handle('runs:start', (_event, request) => {
          state.m19bReviewRequests.push(request)
          return { ok: false, error: '시험에서 요청만 기록' }
        })
        ipcMain.removeHandler('stages:check-settings')
        ipcMain.handle('stages:check-settings', async (...args) => {
          await new Promise((resolve) => setTimeout(resolve, 3000))
          return original(...args)
        })
        return true
      })
      expect(patched).toBe(true)
      // Only the AI review counts: entering a stage may start the app's own check script.
      const requests = (): Promise<number> => app.evaluate(() => (globalThis as unknown as { m19bReviewRequests: { worker: { type: string } }[] }).m19bReviewRequests
        .filter((r) => r.worker.type === 'cli').length)
      await page.getByRole('button',{name:'대상',exact:true}).click()
      const summary = page.locator('.asset-checks > summary')
      for (const [title, button, label] of [['06 부위', /^부위 검토 요청/, '부위 검토'], ['07 방향', /^방향 검토 요청/, '방향 그림']] as const) {
        await page.locator(`.strip-box[title="${title}"]`).click()
        await expect(page.locator('.stage-title h1')).toHaveText(title)
        await expect(summary).toHaveText('검사: 읽는 중')
        await expect(page.getByRole('button',{name:button})).toBeDisabled()
        await expect(page.locator('.stage-review-status')).toHaveText('검사 설정 읽는 중입니다…')
        if (shots) await page.screenshot({ path: join(shots, `m19b-review-reading-${title.slice(0, 2)}.png`) })
        await page.getByRole('button',{name:button}).click({ force: true })
        await expect(summary).toHaveText('검사: 2개 꺼 둠',{timeout:10_000})
        await expect(page.getByRole('button',{name:button})).toBeDisabled()
        await expect(page.locator('.stage-review-status')).toContainText(`${label} 검사를 꺼 두어`)
        expect(await requests()).toBe(0)
      }
    } finally { await app.close() }
  } finally { await rm(temp,{recursive:true,force:true}) }
})
