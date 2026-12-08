import { writeFile } from 'node:fs/promises'
import { callTool } from '../../core/ai/tools'
import { sceneMethod } from '../../core/methods/scene'
import { readScenePreview } from '../../core/methods/scene/preview'
import { StageStore } from '../../core/stage'
import { SCENE_METHOD, SCENE_STAGES, type SceneDocument } from '../../shared/scene'
import { intOption, localKey, need, openStage, type Command } from './aiCommon'

const BACKGROUNDS = ['checker', 'light', 'dark', 'transparent']

/** `aixel preview --out x.png`: the composite at the chosen scale (×1 when --scale is absent), optional flip and backdrop. */
export const previewCommand: Command = async (args) => {
  const out = need([args.options.out], 0, '--out(저장할 PNG)')
  const background = args.options.background ?? 'transparent'
  if (!BACKGROUNDS.includes(background)) throw new Error(`--background는 ${BACKGROUNDS.join(', ')} 가운데 하나입니다`)
  const scale = intOption(args.options, 'scale') ?? 1
  const target = await openStage(args)
  if (target.asset.meta.method === SCENE_METHOD) {
    if (scale !== 1 || background !== 'transparent' || args.options.flip === 'yes') {
      throw new Error('3D 미리보기는 저장된 1배 투명 PNG를 사용합니다.')
    }
    const { asset } = target
    const stage = new StageStore<SceneDocument>(asset, target.stage.stageId)
    const version = intOption(args.options, 'version')
    const subject = version !== undefined ? await stage.readVersion(version) :
      await stage.hasDraft() ? await stage.readDraft() : await stage.latestVersion()
    if (!subject) {
      if (stage.stageId === SCENE_STAGES.render || stage.stageId === SCENE_STAGES.motion) throw new Error('앱에서 렌더하세요.')
      throw new Error('앱에서 열면 미리보기를 그립니다.')
    }
    const { document } = subject
    const bytes = document.render
      ? await sceneMethod.renderPreview(document, { blobs: asset.blobs }, { frame: args.options.frame })
      : await readScenePreview(document, asset.blobs)
    if (!bytes) throw new Error('앱에서 열면 미리보기를 그립니다.')
    await writeFile(out, bytes)
    console.log(`그림을 저장했습니다(×1): ${out}`)
    return
  }
  const key = await localKey(args, 'read', target)
  const result = await callTool({ key, isLive: () => true }, 'pixel_preview', {
    frame: args.options.frame,
    version: intOption(args.options, 'version'),
    scale,
    background,
    flip: args.options.flip === 'yes'
  })
  const image = result.images[result.images.length - 1]
  await writeFile(out, image.png)
  console.log(`${result.text}\n저장했습니다(×${scale}): ${out}`)
}
