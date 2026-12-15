import { useEffect, useLayoutEffect, useRef, useState, type ClipboardEvent } from 'react'
import { STYLE_IMAGE_LIMIT, type StyleAssetImage, type StyleImageRef, type StyleReply, type StyleTarget } from '../../shared/styles'
import './styleImageInput.css'

interface Props {
  root: string
  target: StyleTarget
  images: StyleImageRef[]
  onChange: (images: StyleImageRef[]) => void
  onBusyChange?: (busy: boolean) => void
  label?: string
  maxImages?: number
  minImages?: number
  minimumStatus?: string
  disabled?: boolean
}

/** For a focused picture field, including single-image fields in the new asset form. */
export function handleStyleImagePaste(
  event: ClipboardEvent<HTMLElement>, receive: (image: Blob) => void, report: (message: string) => void
): void {
  const target = event.target
  if (event.defaultPrevented || (target instanceof HTMLElement &&
      target.closest('input, textarea, [contenteditable]:not([contenteditable="false"])'))) return

  event.preventDefault()
  const file = Array.from(event.clipboardData.files).find(({ type }) => type.startsWith('image/'))
    ?? Array.from(event.clipboardData.items)
      .find(({ kind, type }) => kind === 'file' && type.startsWith('image/'))?.getAsFile()
  if (file) receive(file)
  else report('클립보드에 그림 없음')
}

function StyleThumbnail({ root, target, image }: Pick<Props, 'root' | 'target'> & { image: StyleImageRef }) {
  const [src, setSrc] = useState<string>()
  const [failed, setFailed] = useState(false)
  const isDraft = 'draftId' in target
  const id = 'draftId' in target ? target.draftId : target.styleId
  useEffect(() => {
    let active = true
    window.aixelStyles.readImage(root, isDraft ? { draftId: id } : { styleId: id }, image)
      .then((response) => {
        if (!active) return
        if (response.ok) setSrc(response.value)
        else setFailed(true)
      }, () => { if (active) setFailed(true) })
    return () => { active = false }
  }, [root, isDraft, id, image])
  return <div className="style-image-thumb">
    {src ? <img src={src} alt={image.name} /> : failed ? <span>그림을 읽을 수 없음</span> : null}
  </div>
}

/** App messages are short Korean text. System errors (file codes, paths) go into 「오류 상세」. */
export function shownError(error: unknown, fallback: string): { text: string; detail?: string } {
  const message = error instanceof Error ? error.message : ''
  if (message && !/[A-Za-z/\\]/.test(message)) return { text: message }
  return { text: fallback, detail: message || String(error) }
}

function value<T>(response: StyleReply<T>): T {
  if (!response.ok) throw new Error(response.error)
  return response.value
}

export function StyleImageInput(props: Props) {
  const { root, target } = props
  const scope = 'draftId' in target ? ['draft', target.draftId] : ['style', target.styleId]
  return <StyleImageField key={JSON.stringify([root, ...scope])} {...props} />
}

function StyleImageField(props: Props) {
  const { root, target, images, onChange, minImages = 0, label = '대표 그림', minimumStatus, disabled } = props
  const limit = Math.min(props.maxImages ?? STYLE_IMAGE_LIMIT, STYLE_IMAGE_LIMIT)
  const remaining = limit - images.length
  const [status, setStatus] = useState('')
  const [detail, setDetail] = useState('')
  const [busy, setBusy] = useState(false)
  const [choices, setChoices] = useState<StyleAssetImage[] | null>(null)
  const live = useRef({ images, onChange, disabled, limit })
  const active = useRef(false)
  const pending = useRef(false)
  useLayoutEffect(() => { live.current = { images, onChange, disabled, limit } })
  useLayoutEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])

  function report(text: string, more = ''): void {
    setStatus(text)
    setDetail(more)
  }

  async function run(work: () => Promise<void>, failure = '그림을 읽을 수 없음'): Promise<void> {
    if (pending.current || live.current.disabled) return
    pending.current = true
    setBusy(true)
    props.onBusyChange?.(true)
    report('')
    try {
      await work()
    } catch (error) {
      const shown = shownError(error, failure)
      if (shown.detail) console.error(error)
      if (active.current) report(shown.text, shown.detail)
    } finally {
      pending.current = false
      if (active.current) {
        setBusy(false)
        props.onBusyChange?.(false)
      }
    }
  }

  function add(next: StyleImageRef[]): void {
    if (!active.current || live.current.disabled || !next.length) return
    const current = live.current
    const appended = [...current.images, ...next].slice(0, current.limit)
    if (appended.length > current.images.length) {
      live.current = { ...current, images: appended }
      current.onChange(appended)
    }
  }

  async function paste(file?: Blob): Promise<void> {
    await run(async () => {
      const bytes = file ? new Uint8Array(await file.arrayBuffer()) : undefined
      const result = await window.aixelStyles.pasteImage(root, target, bytes)
      if (!result.ok && result.error === '그림이 아님') throw new Error('클립보드에 그림 없음')
      add([value(result)])
    })
  }

  async function showChoices(): Promise<void> {
    if (choices !== null) {
      setChoices(null)
      return
    }
    await run(async () => {
      const entries = value(await window.aixelStyles.assetImages(root))
      if (active.current) setChoices(entries)
    })
  }

  async function useChoice(choice: StyleAssetImage): Promise<void> {
    await run(async () => {
      add([value(await window.aixelStyles.copyAssetImage(root, target, choice.version))])
      if (active.current) setChoices(null)
    })
  }

  const locked = Boolean(disabled) || busy
  const full = remaining <= 0
  return (
    <section aria-label={label} className="style-image-input" tabIndex={0}
      onPaste={(event) => {
        if (!locked && !full) handleStyleImagePaste(event, (file) => { void paste(file) }, (text) => report(text))
      }}
      onKeyDown={(event) => { if (event.key === 'Escape' && choices !== null) { event.stopPropagation(); setChoices(null) } }}>
      <ul className="style-image-slots">
        {images.map((image, index) => <li key={`${image.hash}-${index}`} className="style-image-slot">
          <StyleThumbnail root={root} target={target} image={image} />
          <span className="style-image-name" title={image.name}>{image.name}</span>
          <button className="btn" type="button" aria-label={`${image.name} 빼기`} disabled={locked} onClick={() => {
            report('')
            onChange(images.filter((_image, i) => i !== index))
          }}>빼기</button>
        </li>)}
        {Array.from({ length: Math.max(0, remaining) }, (_unused, index) =>
          <li key={index} className="style-image-slot style-image-empty" aria-hidden="true" />)}
      </ul>
      <div className="style-image-actions">
        <button className="btn" type="button" disabled={locked || full} onClick={() => void run(async () => {
          add(value(await window.aixelStyles.pickImages(root, target, remaining)))
        }, '파일을 읽지 못함')}>파일 고르기</button>
        <button className="btn" type="button" disabled={locked || full} onClick={() => void paste()}>붙여넣기 ⌘V</button>
        <div className="style-image-asset-picker">
          <button className="btn" type="button" aria-expanded={choices !== null && !full} disabled={locked || full}
            onClick={() => void showChoices()}>라이브러리 에셋에서</button>
          {choices !== null && !full && <div className="style-image-asset-choices">
            {choices.length ? choices.map((choice) =>
              <button key={choice.version.assetId} className="btn" type="button" disabled={locked}
                onClick={() => void useChoice(choice)}>{choice.name}</button>)
              : <span>확정한 에셋 그림 없음</span>}
          </div>}
        </div>
        <span className="style-image-status" role="status">{full ? `${limit}장 가득` : status || (images.length < minImages ? minimumStatus : '')}</span>
        {detail && !full ? <details className="style-image-detail"><summary>오류 상세</summary><p>{detail}</p></details> : null}
      </div>
    </section>
  )
}
