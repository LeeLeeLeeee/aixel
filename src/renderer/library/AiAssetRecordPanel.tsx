import { useEffect, useState } from 'react'
import { aiAssetUsage, editRecordText, NO_AI_RECORD, stageToolText, type AiAssetRecord, type AiRecordGame, type AiStageRecord } from '../../shared/aiAssetRecord'
import './aiAssetRecord.css'

function StageCells({ row }: { row: AiStageRecord | null }) {
  if (!row) return <td colSpan={5} className="ai-record-missing">{NO_AI_RECORD}</td>
  return <>
    <td>{row.stage}</td>
    <td>{stageToolText(row)}</td>
    <td>{row.model ?? (row.ai === false ? '—' : NO_AI_RECORD)}</td>
    <td>{row.date ? <time dateTime={row.date}>{new Date(row.date).toLocaleDateString('ko-KR')}</time> : NO_AI_RECORD}</td>
    <td>{editRecordText(row.humanEdited)}</td>
  </>
}

function RecordRows({ asset }: { asset: AiAssetRecord }) {
  const stages = asset.stages.length ? asset.stages : [null]
  const originalStages = asset.original ? asset.original.stages.length ? asset.original.stages : [null] : []
  const total = stages.length + originalStages.length + (asset.original ? 1 : 0)
  return <tbody>
    {stages.map((row, i) => <tr key={i}>
      {i === 0 && <th scope="rowgroup" rowSpan={total} className="ai-record-asset">
        <div className="ai-record-asset-inner">
          <div className="ai-record-art">{asset.image ? <img src={asset.image} alt="" loading="lazy" /> : <span>그림 없음</span>}</div>
          <div><strong>{asset.name}</strong><span>{asset.kind}{asset.original ? ' · 색 변형' : ''}</span></div>
        </div>
      </th>}
      <StageCells row={row} />
    </tr>)}
    {asset.original && <tr className="ai-record-original"><th colSpan={5}>원본 · {asset.original.name}</th></tr>}
    {originalStages.map((row, i) => <tr className="ai-record-original" key={i}><StageCells row={row} /></tr>)}
  </tbody>
}

export function AiAssetRecordPanel({ root }: { root: string }) {
  const [games, setGames] = useState<AiRecordGame[] | null>(null)
  const [game, setGame] = useState('')
  const [rows, setRows] = useState<AiAssetRecord[] | null>(null)
  const [error, setError] = useState('')
  const [saveStatus, setSaveStatus] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let active = true
    window.aixelExport.aiRecordGames().then(value => {
      if (active) setGames(value)
    }, () => { if (active) setError('Workbench 게임 목록을 읽을 수 없습니다.') })
    return () => { active = false }
  }, [])

  useEffect(() => {
    if (!game) return
    let active = true
    window.aixelExport.aiAssetRecords(root, game).then(value => {
      if (active) setRows(value)
    }, () => { if (active) setError('게임에 든 에셋을 읽을 수 없습니다.') })
    return () => { active = false }
  }, [game, root])

  async function save() {
    if (!rows) return
    setSaving(true)
    setSaveStatus('')
    try {
      const saved = await window.aixelExport.saveAiAssetRecords(rows.map(({ image: _image, ...asset }) => asset))
      if (saved) setSaveStatus('CSV를 저장했습니다.')
    } catch {
      setSaveStatus('CSV를 저장하지 못했습니다.')
    } finally {
      setSaving(false)
    }
  }

  const counts = { used: 0, unused: 0, unknown: 0 }
  for (const asset of rows ?? []) counts[aiAssetUsage(asset)]++

  return <section className="ai-record">
    <div className="ai-record-toolbar">
      <label>게임 <select className="input" value={game} disabled={!games?.length || saving} onChange={event => {
        setRows(null)
        setError('')
        setSaveStatus('')
        setGame(event.target.value)
      }}>
        <option value="">게임을 골라 주세요</option>
        {games?.map(entry => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
      </select></label>
      {rows && <span className="hint">에셋 {rows.length}개</span>}
      <button type="button" className="btn" disabled={!rows?.length || saving} onClick={() => void save()}>CSV 저장</button>
    </div>
    {rows && <p className="ai-record-counts">AI 씀 {counts.used}개 · AI 안 씀 {counts.unused}개 · 기록 없음 {counts.unknown}개</p>}
    {saveStatus && <p role="status" className="hint">{saveStatus}</p>}
    {error ? <p role="alert" className="note">{error}</p> :
      !games ? <p role="status" className="note">게임을 읽는 중…</p> :
      !games.length ? <p className="note">Workbench에 등록한 게임이 없습니다.</p> :
      !game ? <p className="note">게임을 고르면 그 게임에 든 에셋의 기록이 나옵니다.</p> :
      !rows ? <p role="status" className="note">에셋 기록을 읽는 중…</p> :
      !rows.length ? <p className="note">이 게임에 들어간 에셋이 없습니다.</p> :
      <div className="ai-record-scroll">
        <table aria-label="AI를 쓴 에셋 기록">
          <thead><tr>{['에셋', '단계', '도구', '모델', '날짜', '손수정'].map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
          {rows.map(asset => <RecordRows key={asset.id} asset={asset} />)}
        </table>
      </div>}
  </section>
}
