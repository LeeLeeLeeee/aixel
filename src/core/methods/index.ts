import { listMethods, registerMethod } from '../method'
import { pixelMethod } from './pixel'
import { pictureSetMethod } from './pictureSet'

/** Registers the built-in drawing methods once. */
export function registerBuiltinMethods(): void {
  if (listMethods().some((m) => m.id === pixelMethod.id)) return
  registerMethod(pixelMethod)
  registerMethod(pictureSetMethod)
}
