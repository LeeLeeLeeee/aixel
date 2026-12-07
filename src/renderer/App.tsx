import { useEffect, useState } from 'react'
import type { LibraryResult } from '../shared/api'
import { isMotionStage } from '../shared/motions'
import { DIRECTIONS_STAGE, RIG_STAGES } from '../shared/rig'
import { StageSettingsProvider } from './common/StageSettings'
import { Editor } from './editor/Editor'
import { Library, type OpenTarget } from './library/Library'
import { MotionScreen } from './stage/MotionScreen'
import { StageScreen } from './stage/StageScreen'
import { assetStatus } from './stage/words'
import { useFocusCount } from './useFocus'

type Screen =
  | { kind: 'library' }
  | { kind: 'stage'; assetId: string; stageId: string; note: string | null }
  | { kind: 'editor'; assetId: string; stageId: string | null }
  | { kind: 'motion'; assetId: string; stageId: string | null; frameIds?: string[] }

export function App(): React.JSX.Element {
  return <StageSettingsProvider><Screens /></StageSettingsProvider>
}

function Screens(): React.JSX.Element {
  const [result, setResult] = useState<LibraryResult | null>(null)
  const [screen, setScreen] = useState<Screen>({ kind: 'library' })

  // Read on start and whenever the window comes back to the front: the game may have written a newer profile.
  const focus = useFocusCount()
  useEffect(() => {
    void window.aixel.currentLibrary().then(setResult)
  }, [focus])

  const library = result?.ok ? result.library : null
  const toLibrary = (): void => {
    setScreen({ kind: 'library' })
    void window.aixel.currentLibrary().then(setResult)
  }
  const open = (t: OpenTarget): void => {
    if (t.stageId) return setScreen({ kind: 'stage', assetId: t.assetId, stageId: t.stageId, note: t.note ?? null })
    if (!library) return
    // The row did not know its stages yet: ask, then open the stage screen, or the editor for an asset without stages.
    void window.aixelStages.listStages({ root: library.root, assetId: t.assetId }).then((r) => {
      const status = r.ok ? assetStatus(r.stages, []) : null
      setScreen(status ? { kind: 'stage', assetId: t.assetId, stageId: status.openStageId, note: null } : { kind: 'editor', assetId: t.assetId, stageId: null })
    })
  }
  // The asset name, from the library list; an asset made a moment ago is listed after the next read.
  const nameOf = (assetId: string): string => library?.assets.find((a) => a.assetId === assetId)?.name ?? '새 에셋'

  if (library && screen.kind === 'editor') {
    const { assetId, stageId } = screen
    const motionStageId = stageId && isMotionStage(stageId) ? stageId : null
    // 05, 06, 07: the editor opens that stage's draft (the part rig screen); other stages open 04.
    const rigStageId = stageId && (RIG_STAGES.some((s) => s === stageId) || stageId === DIRECTIONS_STAGE) ? stageId : null
    const editStageId = motionStageId ?? rigStageId
    const motion = (frameIds?: string[]): void => setScreen({ kind: 'motion', assetId, stageId: motionStageId, frameIds })
    return (
      <Editor
        target={{ root: library.root, assetId, ...(editStageId ? { stageId: editStageId } : {}) }}
        onBack={motionStageId ? () => motion() : toLibrary}
        onStage={motionStageId ? () => motion() : stageId ? () => setScreen({ kind: 'stage', assetId, stageId, note: null }) : null}
        onRedoCuts={motionStageId ? motion : undefined}
      />
    )
  }
  if (library && screen.kind === 'motion') {
    const { assetId, stageId, frameIds } = screen
    return (
      <MotionScreen
        key={assetId}
        root={library.root}
        assetId={assetId}
        assetName={nameOf(assetId)}
        stageId={stageId}
        frameIds={frameIds}
        onLibrary={toLibrary}
        onBase={() => setScreen({ kind: 'stage', assetId, stageId: '04-touch', note: null })}
        onOpen={(stageId) => setScreen({ kind: 'motion', assetId, stageId })}
        onEditor={(stageId) => setScreen({ kind: 'editor', assetId, stageId })}
      />
    )
  }
  if (library && screen.kind === 'stage') {
    const { assetId } = screen
    return (
      <StageScreen
        root={library.root}
        assetId={assetId}
        assetName={nameOf(assetId)}
        stageId={screen.stageId}
        note={screen.note}
        onLibrary={toLibrary}
        onStage={(stageId) => setScreen({ kind: 'stage', assetId, stageId, note: null })}
        onEditor={() => setScreen({ kind: 'editor', assetId, stageId: RIG_STAGES.some((s) => s === screen.stageId) || screen.stageId === DIRECTIONS_STAGE ? screen.stageId : '04-touch' })}
        onMotions={() => setScreen({ kind: 'motion', assetId, stageId: null })}
      />
    )
  }
  return <Library result={result} onResult={setResult} onOpen={open} />
}
