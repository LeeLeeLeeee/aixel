import { useState } from 'react'
import { MANNEQUIN_STAGE } from '../../../shared/mannequin'
import { DIRECTIONS_STAGE } from '../../../shared/rig'
import { useImageSize } from '../../common/images'
import { AddDirections, AddMannequin, AddPartRig, OutlineSetting } from '../../common/CharacterStageOptions'
import { CharacterTodos, useCharacterTodos } from '../../stage/CharacterTodos'
import { CheckSettingsMenu, useCheckSettings } from '../../stage/CheckSettings'
import { mapWords } from '../../stage/words'
import { useCharacterStyle } from '../../stage/tasks/CharacterTaskScreen'
import { RigConfigurationDialog } from './RigConfigurationDialog'
import type { CharacterAsset } from '../contract'

export function CharacterName({ asset, open, toggle }: { asset: CharacterAsset; open: boolean; toggle: () => void }): React.JSX.Element {
  const { name, root, assetId, view, game } = asset
  const [rigOpen, setRigOpen] = useState(false)
  const { styleLine, dialog } = useCharacterStyle(root, assetId, name, true, open, () => asset.onStage('01-design'))
  const picture = view.stages.find(({ def }) => def.id === '04-touch')?.versions.at(-1)?.preview
  const size = useImageSize(open ? picture ?? null : null)
  return <>
    <span className="crumb-wrap ws-menu-wrap" data-ws-menu>
      <span className="crumb-sep">/</span>
      <button type="button" className="ws-character-name" aria-expanded={open} onClick={toggle}>{name}<span aria-hidden="true" className="ws-caret">▾</span></button>
      {open && <div className="ws-menu ws-character-info" role="dialog" aria-label={mapWords.info}>
        <div>{mapWords.pixelCharacter}{size && ` · ${size.width}×${size.height}px`}</div>
        {styleLine}
        <button type="button" className="ws-btn" onClick={() => { toggle(); setRigOpen(true) }}>몸 종류·시작 자세 바꾸기</button>
        {game.error ? <button className="ws-btn" title={game.error} onClick={game.reload}>{mapWords.reloadGame}</button>
          : game.info && <div className={game.info.profile?.changed ? 'hint-warn' : 'hint'}>{game.info.profile?.text ?? mapWords.noProfile}</div>}
        {game.info?.palette && <div className="hint-warn">{game.info.palette}</div>}
        {view.graph.finish?.sent && <div title={view.graph.finish.sent}>{mapWords.outlineChanged}</div>}
      </div>}
    </span>
    {dialog}
    {rigOpen && <RigConfigurationDialog root={root} assetId={assetId} close={() => setRigOpen(false)} changed={(stageId) => {
      setRigOpen(false)
      asset.reload()
      asset.onStage(stageId)
    }} />}
  </>
}

export interface CharacterCheckSettings {
  settings: ReturnType<typeof useCheckSettings>
  onSaved: () => void
}

export function CharacterChecks({ asset, shared }: { asset: CharacterAsset; shared?: CharacterCheckSettings }): React.JSX.Element {
  const { root, assetId, view: { graph }, reload } = asset
  const [message, setMessage] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const settings = useCheckSettings({ root, assetId }, 0, !shared)
  return <div className="ws-character-checks">
    {graph.outline !== undefined && <OutlineSetting root={root} assetId={assetId} required={graph.outline}
      byFinish={!!graph.finish?.settings?.outline} onSaved={reload} setMessage={setMessage} />}
    <CheckSettingsMenu target={{ root, assetId }} settings={shared?.settings ?? settings} open={open} onOpen={setOpen}
      outline={graph.outline !== undefined} onSaved={shared?.onSaved ?? reload} setMessage={setMessage} />
    {message && <p role="status">{message}</p>}
  </div>
}

export function CharacterNotices({ asset, onLook }: { asset: CharacterAsset; onLook: (key: string) => boolean }): React.JSX.Element {
  const { root, assetId, stageId, runs, onTodo } = asset
  const todos = useCharacterTodos({ root, assetId, current: stageId, runs })
  return <CharacterTodos todos={todos} runs={runs} onOpen={onTodo} lookAcrossStages onLook={row => {
    const { focus } = row
    if (focus.kind !== 'check') return
    if (row.stageId === stageId && focus.checkKey && onLook(focus.checkKey)) return
    onTodo({ ...row, focus: { ...focus, editor: false } })
  }} />
}

export function CharacterAdd({ asset, step, close }: { asset: CharacterAsset; step: string; close: () => void }): React.JSX.Element {
  const { root, assetId, view: { graph } } = asset
  const [message, setMessage] = useState<string | null>(null)
  const onAdded = (): void => {
    close()
    asset.onStage(step === 'directions' ? DIRECTIONS_STAGE : step === 'blocks' ? MANNEQUIN_STAGE : '05-joints')
  }
  const props = { root, assetId, setMessage, onAdded }
  return <div className="ws-menu ws-character-add" role="dialog" aria-label={mapWords.addStage} data-ws-menu>
    {step === 'directions' ? <AddDirections {...props} sets={graph.directionSetsToAdd ?? []} blocked={graph.directionSetsBlocked ?? []} />
      : step === 'blocks' ? <AddMannequin {...props} name={asset.name} onCopy={asset.onBodyCopy} needsBody={!!graph.mannequinNeedsBody} />
        : <AddPartRig {...props} custom={!!graph.mannequinAddable} />}
    {message && <p role="status">{message}</p>}
    <button type="button" className="ws-btn" onClick={close}>{mapWords.close}</button>
  </div>
}
