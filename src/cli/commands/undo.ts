import { documentHash } from '../../core/stage'
import { openStage, type Command } from './aiCommon'

/** `aixel undo`: undoes the newest edit bundle, whoever made it (the person's own history, as in the editor). */
export const undoCommand: Command = async (args) => {
  const { stage } = await openStage(args)
  const bundle = await stage.undo()
  if (!bundle) {
    console.log('되돌릴 편집이 없습니다')
    return
  }
  console.log(`되돌렸습니다: ${bundle.author} 「${bundle.reason}」 (${bundle.id})\n새 문서 해시: ${documentHash((await stage.readDraft()).document)}`)
}

export const redoCommand: Command = async (args) => {
  const { stage } = await openStage(args)
  const bundle = await stage.redo()
  if (!bundle) {
    console.log('다시 할 편집이 없습니다')
    return
  }
  console.log(`다시 했습니다: ${bundle.author} 「${bundle.reason}」 (${bundle.id})\n새 문서 해시: ${bundle.afterHash}`)
}
