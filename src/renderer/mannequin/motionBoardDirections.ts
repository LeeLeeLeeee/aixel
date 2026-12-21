import { characterViewpoint, type CharacterCamera } from '../../shared/mannequin'
import { poseDirections, type PoseDirection } from '../../shared/motionPose'

/** The rows a character's 자세 screen makes: the drawn directions and the ones flipped from them. */
export function boardDirections(camera: CharacterCamera): Pick<PoseDirection, 'dir' | 'flip'>[] {
  return poseDirections(camera, characterViewpoint({ camera }, {}).base)
}
