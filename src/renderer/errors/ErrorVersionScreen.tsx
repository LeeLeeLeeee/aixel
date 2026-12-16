import { useEffect, useState } from 'react'
import type { AixelStagesApi } from '../../shared/stages'
import { TopBar } from '../common/TopBar'
import { Single } from '../stage/Picture'

export function ErrorVersionScreen({ root, assetId, assetName, stageId, versionId, onLibrary, onWork }: {
  root: string
  assetId: string
  assetName: string
  stageId: string
  versionId: string
  onLibrary: () => void
  onWork: () => void
}): React.JSX.Element {
  const [result, setResult] = useState<Awaited<ReturnType<AixelStagesApi['listStages']>> | 'failed' | null>(null)
  useEffect(() => {
    let live = true
    void window.aixelStages.listStages({ root, assetId }).then(
      (next) => { if (live) setResult(next) },
      () => { if (live) setResult('failed') }
    )
    return () => { live = false }
  }, [root, assetId])
  const stage = result && result !== 'failed' && result.ok ? result.stages.find(({ def }) => def.id === stageId) : undefined
  const version = stage?.versions.find((row) => String(row.version) === versionId)
  const title = stage && version ? `${stage.def.label} ${version.version}판` : '오류가 기록된 판'
  return <div className="app">
    <TopBar root={root} crumbs={[{ label: '라이브러리', onClick: onLibrary }, { label: assetName }]} />
    <div className="stage-body">
      <main className="stage-main">
        <header className="stage-title">
          <h1>{title}</h1>
          <button type="button" className="btn" onClick={onWork}>작업 그림으로 돌아가기</button>
        </header>
        {version ? <div className="pic-area">
          <Single src={version.preview} label="확정 그림" backdrop="dark" marks={[]} paint={null} />
        </div> : <p role="status">{!result ? '판을 읽는 중…' : result === 'failed' || !result.ok
          ? '판을 읽지 못했습니다.' : '기록된 판을 찾을 수 없습니다.'}</p>}
      </main>
    </div>
  </div>
}
