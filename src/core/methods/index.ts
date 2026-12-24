import { listMethods, registerMethod } from '../method'
import { pixelMethod } from './pixel'
import { pictureSetMethod } from './pictureSet'
import { paintMethod } from './paint'
import { sceneMethod } from './scene'
import { effectValuesMethod } from './effectValues/method'
import { uiMethod } from './ui'

/** Registers the built-in drawing methods once. */
export function registerBuiltinMethods(): void {
  if (listMethods().some((m) => m.id === pixelMethod.id)) return
  registerMethod(pixelMethod)
  registerMethod(pictureSetMethod)
  registerMethod(paintMethod)
  registerMethod(sceneMethod)
  registerMethod(effectValuesMethod)
  registerMethod(uiMethod)
}
