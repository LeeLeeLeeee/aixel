import { useEffect, useState } from 'react'
import { SCENE_STAGES } from '../../shared/scene'
import { PROP_FINISH_STAGE } from '../../shared/kinds'
import type { AssetInputChoice, AssetOutputChoice, PictureSet, PictureSetDirection, PictureSetPick } from '../../shared/assetInputs'
import { DIRECTION_WORDS } from '../../shared/rig'
import type { InputVersionRef } from '../../shared/stages'
import type { LibraryStyle, StyleImageRef, StyleRef } from '../../shared/styles'
import type { PaletteRef } from '../../shared/palettes'
import { handleStyleImagePaste } from '../common/StyleImageInput'
import { styleKey } from './libraryModel'
import type { LibraryDesign, LibraryDesignPick } from '../../shared/stageSetup'
import type { StartBody } from '../../shared/bodyPlan'

export type PictureSetFields = Pick<PictureSet, 'baseDirection' | 'loop'> & {
  directions: { id: PictureSetDirection; frames: { durationMs: number; png?: string | null }[] }[]
}

export interface DesignSelection {
  choice: AssetInputChoice
  set: PictureSetFields
  propPicture?: boolean
  propPalette?: string[]
}

export function allPictures(set: PictureSetFields, design: PictureSetPick['design'] = { direction: set.baseDirection, frame: 0 }): PictureSetPick {
  return {
    design,
    directions: set.directions.map(({ id, frames }) => ({
      id, frames: frames.map(({ durationMs }, frame) => ({ frame, durationMs }))
    })),
    loop: set.loop
  }
}

const directionWord = (id: PictureSetDirection) => id === 'single' ? '한 방향' : DIRECTION_WORDS[id]

export function PicturePickFields({ set, pick, onPick }: { set: PictureSetFields; pick: PictureSetPick; onPick: (pick: PictureSetPick) => void }) {
  const start = set.directions.find(({ id }) => id === pick.design.direction)!
  return <div className="kind-fields">
    <label>시안으로 넣을 컷 · {directionWord(start.id)}
      <select className="input" value={pick.design.frame} onChange={(event) => onPick({ ...pick, design: { direction: start.id, frame: Number(event.target.value) } })}>
        {start.frames.map(({ durationMs }, frame) => <option key={frame} value={frame}>{frame + 1}번째 컷 · {durationMs}ms</option>)}
      </select>
    </label>
    <p>참고할 컷 · 방향 그림과 동작 시간</p>
    {set.directions.map(({ id, frames }) => <fieldset key={id} className="kind-fields">
      <legend>{directionWord(id)} 컷</legend>
      <div className="pill-row">
        {frames.map(({ durationMs }, frame) => <label key={frame}>
          <input type="checkbox" checked={pick.directions.find((row) => row.id === id)?.frames.some((item) => item.frame === frame) ?? false}
            onChange={(event) => {
              const selected = new Set(pick.directions.find((row) => row.id === id)?.frames.map((item) => item.frame))
              if (event.target.checked) selected.add(frame)
              else selected.delete(frame)
              const next = frames.flatMap((item, index) => selected.has(index) ? [{ frame: index, durationMs: item.durationMs }] : [])
              onPick({ ...pick, directions: set.directions.flatMap((row) => {
                if (row.id === id) return next.length ? [{ id, frames: next }] : []
                const old = pick.directions.find((group) => group.id === row.id)
                return old ? [old] : []
              }) })
            }} /> {frame + 1} · {durationMs}ms
        </label>)}
      </div>
    </fieldset>)}
  </div>
}

function versionKey(ref: InputVersionRef): string {
  return `${ref.assetId}/${ref.stageId}/${ref.version}/${ref.hash}`
}

export interface StartingPicture {
  png: Uint8Array
  preview: string
  /** W90 토리 ③: another asset's 시안; it is copied by the app with its hash checked, `png` is then empty. */
  /** W91 ④: `body`, the 시안's character's body kind; `pickedAt`, when it was picked (a hand change after it stays). */
  from?: { pick: LibraryDesignPick; name: string; label: string; body?: StartBody; pickedAt: number }
}

/** The shortest start of the id (4 letters at least) that no other id in the list shares; the whole id if none does. */
export function uniquePrefix(id: string, ids: readonly string[]): string {
  for (let length = 4; length < id.length; length++) {
    const start = id.slice(0, length)
    if (ids.every((other) => other === id || !other.startsWith(start))) return start
  }
  return id
}

const designValue = ({ assetId, candidateId }: Pick<LibraryDesignPick, 'assetId' | 'candidateId'>): string => `design:${assetId}:${candidateId}`

export async function pictureFromBlob(image: Blob, preservePng = false): Promise<StartingPicture> {
  if (preservePng && image.type === 'image/png') {
    const preview = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onerror = () => reject(reader.error)
      reader.onload = () => resolve(String(reader.result))
      reader.readAsDataURL(image)
    })
    return { preview, png: new Uint8Array(await image.arrayBuffer()) }
  }
  const bitmap = await createImageBitmap(image)
  const canvas = document.createElement('canvas')
  canvas.width = bitmap.width
  canvas.height = bitmap.height
  const context = canvas.getContext('2d')
  if (!context) {
    bitmap.close()
    throw new Error('그림을 읽을 수 없음')
  }
  context.drawImage(bitmap, 0, 0)
  bitmap.close()
  const preview = canvas.toDataURL('image/png')
  const bytes = atob(preview.slice(preview.indexOf(',') + 1))
  return { preview, png: Uint8Array.from(bytes, (byte) => byte.charCodeAt(0)) }
}

export function DesignInput({ root, outputs, selected, onChange, paste, designs = [], showPreview = true, showCuts = true, preservePng = false }: {
  root: string; outputs: AssetOutputChoice[]; selected: DesignSelection | null; onChange: (value: DesignSelection | null) => void
  paste?: { picture: StartingPicture | null; onPicture: (picture: StartingPicture | null) => void; beginRead: () => () => boolean }
  /** W90 토리 ③: the library's 시안 (with `paste`), confirmed or not. */
  designs?: LibraryDesign[]
  showPreview?: boolean
  showCuts?: boolean
  preservePng?: boolean
}) {
  const [pasteStatus, setPasteStatus] = useState('')
  const [reading, setReading] = useState(false)
  const readPicture = async (file?: Blob): Promise<void> => {
    if (!paste || reading) return
    const stillCurrent = paste.beginRead()
    setReading(true)
    setPasteStatus('')
    try {
      const items = file ? [] : await navigator.clipboard.read()
      const item = items.find(({ types }) => types.some((type) => type.startsWith('image/')))
      const type = item?.types.find((type) => type.startsWith('image/'))
      const image = file ?? (item && type ? await item.getType(type) : null)
      if (!stillCurrent()) return
      if (!image) return setPasteStatus('클립보드에 그림 없음')
      const picture = await pictureFromBlob(image, preservePng)
      if (!stillCurrent()) return
      onChange(null)
      paste.onPicture(picture)
    } catch {
      if (stillCurrent()) setPasteStatus('클립보드 그림 읽기 실패')
    } finally {
      setReading(false)
    }
  }
  const choice = selected?.choice
  const cut = choice?.pick?.design ?? (selected && { direction: selected.set.baseDirection, frame: 0 })
  const from = paste?.picture?.from
  const value = from ? designValue(from.pick) : paste?.picture ? 'pasted' : choice ? versionKey(choice.version) : ''
  const libraryDesigns = paste ? designs.flatMap(({ assetId, name, profileVersion, candidates, body }) => {
    // Two assets of one name (a character made again on a newer profile) are told apart by that profile, then by id.
    const same = designs.filter((other) => other.name === name)
    const twins = same.filter((other) => other.profileVersion === profileVersion).map((other) => other.assetId)
    const owner = same.length < 2 ? name : `${name} · ${profileVersion === null ? '프로필 없음' : `${profileVersion}판 기준`}${twins.length > 1 ? ` · ${uniquePrefix(assetId, twins)}` : ''}`
    return candidates.map(({ candidateId, number, blob }) => ({
      key: designValue({ assetId, candidateId }), pick: { assetId, candidateId, blob }, name, label: `${owner} · 시안 ${number}`, body }))
  }) : []
  const pickDesign = async (row: typeof libraryDesigns[number]): Promise<void> => {
    if (!paste) return
    const stillCurrent = paste.beginRead()
    const pickedAt = Date.now()
    setReading(true)
    try {
      const preview = await window.aixelStageSetup.libraryDesignPreview(root, row.pick)
      if (!stillCurrent()) return
      if (!preview) return setPasteStatus('시안 읽기 실패 · 목록을 다시 열어 주세요')
      onChange(null)
      paste.onPicture({ png: new Uint8Array(), preview, from: { pick: row.pick, name: row.name, label: row.label, ...(row.body ? { body: row.body } : {}), pickedAt } })
    } catch {
      if (stillCurrent()) setPasteStatus('시안 읽기 실패 · 목록을 다시 열어 주세요')
    } finally {
      setReading(false)
    }
  }
  const sets = outputs.flatMap(({ assetId, name, output, version, kind, propPalette }) =>
    output?.shape === 'picture-set' && version ? [{ assetId, name, set: output.set, version, propPalette, propPicture: kind === 'prop' && version.stageId === PROP_FINISH_STAGE, key: versionKey(version) }] : [])
  const pinned = choice && !sets.some((row) => row.key === value) ? choice : null
  return <div className="kind-fields" role={paste ? 'group' : undefined} aria-label={paste ? '시작할 그림 입력' : undefined}
    tabIndex={paste ? 0 : undefined} onPaste={paste ? (event) => {
      handleStyleImagePaste(event, (file) => { void readPicture(file) }, () => setPasteStatus('클립보드에 그림 없음'))
    } : undefined}>
    <label htmlFor="new-design-source">시작할 그림</label>
    <select id="new-design-source" className="input" value={value} disabled={reading} onChange={(event) => {
      if (event.target.value === value) return
      setPasteStatus('')
      const design = libraryDesigns.find(({ key }) => key === event.target.value)
      if (design) return void pickDesign(design)
      paste?.beginRead()
      paste?.onPicture(null)
      const row = sets.find(({ key }) => key === event.target.value)
      if (!row) return onChange(null)
      onChange({ choice: { slot: 'design', assetId: row.assetId, name: row.name, version: row.version, pick: allPictures(row.set) }, set: row.set, propPicture: row.propPicture, propPalette: row.propPalette })
    }}>
      <option value="">고르지 않음</option>
      {paste?.picture && !from ? <option value="pasted">붙여넣은 그림</option> : null}
      {pinned ? <option value={value}>{pinned.name ?? '선택한 그림'} · {pinned.version.version}판</option> : null}
      {sets.map(({ key, name, version }) => <option key={key} value={key}>{name} · {version.version}판</option>)}
      {libraryDesigns.length ? <optgroup label="라이브러리 시안">
        {libraryDesigns.map(({ key, label }) => <option key={key} value={key}>{label}</option>)}
      </optgroup> : null}
    </select>
    {paste ? <div className="pill-row new-picture-paste">
      <button type="button" className="btn" disabled={reading} onClick={() => void readPicture()}>붙여넣기</button>
      <span className="hint" role="status">{pasteStatus}</span>
    </div> : null}
    {paste?.picture ? <div className="new-design-preview">
      {showPreview && <img src={paste.picture.preview} alt={from ? `시작 그림 · ${from.label}` : '붙여넣은 시작 그림'} />}
      <button className="btn" type="button" disabled={reading} onClick={() => { paste.beginRead(); paste.onPicture(null); setPasteStatus('') }}>그림 빼기</button>
    </div> : null}
    {showPreview && selected && cut ? <DesignPreview key={`${value}/${cut.direction}/${cut.frame}`} root={root} selected={selected} cut={cut} /> : null}
    {showCuts && selected && !selected.propPicture && selected.choice.pick ? <PicturePickFields set={selected.set} pick={selected.choice.pick}
      onPick={(pick) => onChange({ ...selected, choice: { ...selected.choice, pick } })} /> : null}

  </div>
}

function StyleThumb({ root, styleId, image, label = '' }: { root: string; styleId: string; image?: StyleImageRef; label?: string }) {
  const [picture, setPicture] = useState<{ hash: string; src: string }>()
  useEffect(() => {
    if (!image) return
    let active = true
    void window.aixelStyles.readImage(root, { styleId }, image).then((reply) => {
      if (active && reply.ok) setPicture({ hash: image.hash, src: reply.value })
    }, () => {})
    return () => { active = false }
  }, [root, styleId, image])
  return <span className="new-style-thumb">{picture && picture.hash === image?.hash ? <img src={picture.src} alt={label} /> : null}</span>
}

export function NewStyleField({ root, styles, selected, gameDefault, label, status, disabled, enabled, retry, palette, paletteName, testImages, onSelect, onNew }: {
  root: string; styles: LibraryStyle[]; selected: LibraryStyle | null; gameDefault: StyleRef | null
  label: string; status: string; disabled: boolean; enabled: boolean; retry?: () => void; palette?: PaletteRef | null
  paletteName: (ref: PaletteRef) => string; testImages: ReadonlyMap<string, StyleImageRef>; onSelect: (style: LibraryStyle | null) => void; onNew?: () => void
}) {
  const [open, setOpen] = useState(false)
  const isOpen = enabled && open
  const selectedTest = selected && testImages.get(styleKey(selected))
  const paletteNote = (style: LibraryStyle | null): string => {
    const recommended = style?.paletteRef
    return recommended && (recommended.paletteId !== palette?.paletteId || recommended.version !== palette.version)
      ? `어울리는 팔레트 ${paletteName(recommended)} · 지금 팔레트와 다름` : ''
  }
  const choose = (style: LibraryStyle | null) => { onSelect(style); setOpen(false) }
  return <div className="new-style-field" onBlur={(event) => {
    if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false)
  }} onKeyDown={(event) => {
    if (event.key === 'Escape' && isOpen) {
      event.currentTarget.querySelector('button')?.focus()
      setOpen(false)
      event.stopPropagation()
    }
  }}>
    <label className="field-label" htmlFor="new-style">{label}</label>
    <button className="btn new-style-trigger" id="new-style" type="button" aria-expanded={isOpen} aria-controls={isOpen ? 'new-style-options' : undefined}
      aria-describedby="new-style-status" disabled={!enabled || disabled} onClick={() => setOpen(!isOpen)}>
      {selected ? `${selected.name} ${selected.version}판` : status.includes('찾을 수 없음') ? '찾을 수 없음' : '고르지 않음'} <span aria-hidden="true">⌄</span>
    </button>
    <div className="new-style-status" id="new-style-status">
      <p className="hint" role="status">{status}</p>
      {selected ? <>
        <StyleThumb key={styleKey(selected)} root={root} styleId={selected.styleId}
          image={selectedTest || selected.representativeImages[0]} label={selectedTest ? '최근 시험 그림' : '대표 그림'} />
        {!selectedTest ? <span className="hint">시험 그림 없음</span> : null}
      </> : null}
    </div>
    {selected && paletteNote(selected) ? <p className="hint">{paletteNote(selected)}</p> : null}
    {retry ? <button type="button" className="btn" disabled={disabled} onClick={retry}>다시 찾기</button> : null}
    {isOpen ? <div className="new-style-options" id="new-style-options" role="group" aria-label="고를 화풍">
      <div className="new-style-scroll">
        {styles.map((style) => {
          const representative = style.representativeImages[0]
          const testImage = testImages.get(styleKey(style))
          return <button className="btn new-style-option" type="button" key={styleKey(style)}
            aria-pressed={!!selected && styleKey(style) === styleKey(selected)} onClick={() => choose(style)} disabled={disabled}>
            <StyleThumb root={root} styleId={style.styleId} image={representative ?? testImage}
              label={representative ? '대표 그림' : '최근 시험 그림'} />
            {representative && testImage && testImage.hash !== representative.hash
              ? <StyleThumb root={root} styleId={style.styleId} image={testImage} label="최근 시험 그림" /> : null}
            <span><strong>{style.name} {style.version}판</strong>
              {gameDefault && styleKey(style) === styleKey(gameDefault) ? <span className="hint">게임 기본</span> : null}
              {!testImage ? <span className="hint">시험 그림 없음</span> : null}
              {paletteNote(style) ? <span className="hint">{paletteNote(style)}</span> : null}
            </span>
          </button>
        })}
        <button className="btn" type="button" disabled={disabled} onClick={() => choose(null)}>고르지 않음</button>
      </div>
      {onNew ? <button className="btn" type="button" disabled={disabled} onClick={() => { setOpen(false); onNew() }}>화풍 만들기</button> : null}
    </div> : null}
  </div>
}

/** 고른 시안 컷의 그림. 읽는 중이면 undefined, 없으면 null입니다. */
export function useDesignPicture(root: string, selected: DesignSelection | null, cut: PictureSetPick['design'] | null): string | null | undefined {
  const { assetId, stageId, version, hash } = selected?.choice.version ?? {}
  const { direction, frame } = cut ?? {}
  const pinnedPng = selected?.set.directions.find(({ id }) => id === direction)?.frames[frame ?? 0]?.png
  const key = `${assetId}/${stageId}/${version}/${hash}/${direction}/${frame}`
  const [preview, setPreview] = useState<{ key: string; png: string | null }>()
  useEffect(() => {
    if (pinnedPng || !assetId || !stageId || version === undefined || !hash || !direction || frame === undefined) return
    let active = true
    void window.aixelStageSetup.designPreview(root, { assetId, stageId, version, hash }, { direction, frame })
      .then((png) => { if (active) setPreview({ key, png }) }, () => { if (active) setPreview({ key, png: null }) })
    return () => { active = false }
  }, [root, key, pinnedPng])
  return pinnedPng ?? (preview?.key === key ? preview.png : undefined)
}

export function DesignPicture({ selected, cut, png }: { selected: DesignSelection; cut: PictureSetPick['design']; png: string | null | undefined }): React.JSX.Element {
  const caption = png
    ? selected.propPicture ? '기준 그림' : `${directionWord(cut.direction)} · 컷 ${cut.frame + 1}`
    : png === undefined ? '그림 읽는 중' : '미리 보기 없음'
  return <div className="new-design-preview">
    {png ? <img src={png} alt={selected.choice.version.stageId === SCENE_STAGES.render ? '고른 렌더 그림' : '시작할 그림 미리 보기'} /> : null}
    <span>{caption}</span>
  </div>
}

function DesignPreview({ root, selected, cut }: { root: string; selected: DesignSelection; cut: PictureSetPick['design'] }): React.JSX.Element {
  return <DesignPicture selected={selected} cut={cut} png={useDesignPicture(root, selected, cut)} />
}
