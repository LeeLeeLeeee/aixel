import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { writeTestSettings } from './taskFixture'
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { Vector3 } from 'three'
import { openAsset, saveAssetMeta } from '../../src/core/asset'
import { actBodyPlan, listBodyPlans, openBodyPlan, startBodyPlan } from '../../src/core/bodyPlanLibrary'
import { createLibrary, type Library } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { mannequinChanges, mannequinLayer } from '../../src/core/methods/pixel/mannequin'
import { blankImage, decodePng, encodePng, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { createCharacter } from '../../src/core/stages'
import { pixelDocument } from '../../src/core/stages/pictures'
import { MANNEQUIN_STAGE, type MannequinFit } from '../../src/shared/mannequin'
import { editWords } from '../../src/shared/mannequinHandles'
import { angleFrame, posedBounds, posedModel, screenBounds } from '../../src/shared/mannequinModel'
import { confirmTestStage, runTestRigStage } from '../fixtures/rigCharacter'
import { cameraFrame } from '../../src/renderer/mannequin/mannequinView'
import { DRAG_ORBIT, orbitForHandles } from './mannequinOrbit'
import { toStageScreen } from './stageScreen'
import { requirePrereqs } from './prereqs'
async function withTouch(lib: Library, name: string, partRig: 'biped' | 'quadruped', mannequin: boolean, png: Buffer, bodyPlan?: { id: string; version: number }): Promise<string> {
  const { asset } = await createCharacter(lib.root, { name, request: name, gameId: null, partRig: bodyPlan ? 'custom' : partRig, mannequin, bodyPlan })
  const image = decodePng(png)
  const colors = new Set<string>()
  for (let i = 0; i < image.data.length; i += 4) {
    if (image.data[i + 3]) colors.add(`#${[0, 1, 2].map((c) => image.data[i + c].toString(16).padStart(2, '0')).join('')}`)
  }
  const store = new StageStore<PixelDocument>(asset, '04-touch')
  await store.createDraft(pixelDocument(image.width, image.height, [...colors], await asset.blobs.put(png, 'png')), 'human', { inputs: [], startedFrom: null })
  await store.commitVersion('human')
  return asset.meta.assetId
}
import { openStage } from './w82Tabs'
function mouse() {
 const im = blankImage(64,64)
 const oval=(cx:number,cy:number,w:number,h:number,color:string)=>{
  for(let y=0;y<64;y++) for(let x=0;x<64;x++) {
   const d=((x-cx)/w)**2+((y-cy)/h)**2
   if(d<=1) setPixel(im,x,y,d>(1-1/h)**2 ? '#713e33': color)
  }
 }
 oval(24,53,5,2,'#c4875f');oval(39,53,5,2,'#ffb869')
 oval(30,42,17,10,'#d78650');oval(32,44,11,7,'#ffefc8')
 oval(32,35,18,3,'#3e78aa');oval(19,42,4,3,'#f9af76')
 oval(21,14,6,6,'#f6a669');oval(38,14,6,6,'#f6a669')
 oval(31,23,20,12,'#f6ad64');oval(41,28,11,6,'#ffefc8')
 oval(42,21,1,2,'#713e33');oval(51,26,1,1,'#713e33')
 return encodePng(im)
}
test('동글이',async()=>{
 registerBuiltinMethods()
 const temp=await mkdtemp(join(tmpdir(),'aixel-278-'))
 const lib=await createLibrary(join(temp,'lib'),'동글')
 const id=await withTouch(lib,'동글이','biped',true,mouse())
 await writeTestSettings(join(temp,'electron'))
 const app=await electron.launch({args:['.', '--user-data-dir='+join(temp,'electron')],env:{...process.env,AIXEL_LIBRARY:lib.root,QUIET_WINDOW:'1'}})
 try{
 const page=await app.firstWindow()
 await page.setViewportSize({width:1440,height:900})
 page.setDefaultTimeout(5000)
 const click=async(name:string)=>page.getByRole('button',{name,exact:true}).first().click()
 await click('동글이')
 await openStage(page,'모형')
 await page.waitForTimeout(900)
 if(!await page.locator('.mq-handles').count())await click('모형 맞추기')
 await expect(page.locator('.mq-handles')).toBeVisible()
 await page.waitForTimeout(950)
 console.log((await page.locator('body').innerText()).slice(-375))
 await page.screenshot({path:'../../shots/7-'+process.env.V+'.png'})
 }finally{await app.close()}
})
