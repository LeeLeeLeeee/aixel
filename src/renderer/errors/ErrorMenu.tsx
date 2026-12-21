import type { SettingsTab } from '../common/StageSettings'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ErrorDialog } from './ErrorDialog'
import { useOpenErrorOccurrence, type LeaveForError } from './errorNavigation'
import { errorListing, type ErrorListing } from './errorView'
import './errors.css'

type Props = {
  root: string | null
  openSettings: (tab: SettingsTab) => void
  leaveForError?: LeaveForError
}

export function ErrorMenu(props: Props): React.JSX.Element | null {
  if (typeof window === 'undefined' || !window.aixelErrors) return null
  // Top bars can survive a library switch. Keep dialogs and pending responses scoped to their original library.
  return <RootErrors key={props.root ?? ''} {...props} />
}

function RootErrors({ root, openSettings, leaveForError }: Props): React.JSX.Element {
  const [listing, setListing] = useState<ErrorListing | null>(null)
  const [revision, setRevision] = useState(0)
  const [readError, setReadError] = useState(false)
  const [open, setOpen] = useState<{ id?: string } | null>(null)
  const slot = useRef<HTMLSpanElement>(null)
  const api = window.aixelErrors
  const reload = useCallback(() => setRevision((current) => current + 1), [])
  useEffect(() => api.onChanged(reload), [api, reload])
  useEffect(() => {
    let live = true
    void errorListing(api, root).then((next) => {
      if (!live) return
      setListing(next)
      setReadError(false)
    }, () => { if (live) setReadError(true) })
    return () => { live = false }
  }, [api, root, revision])
  useOpenErrorOccurrence(useCallback((request) => {
    if (request.root === root && slot.current?.getClientRects().length) setOpen({ id: request.id })
  }, [root]))

  const close = (): void => setOpen(null)
  const unread = listing?.unread ?? 0
  return <>
    <span className="err-slot" ref={slot}>
      {!!listing?.count || readError ? <button type="button" className="btn btn-sm err-trigger"
        aria-haspopup="dialog" data-unread={unread > 0} onClick={() => setOpen({})}
        title={readError ? '오류 목록 열기' : `확인하지 않은 원인 묶음 ${unread}`}>
        {readError && !listing ? '오류' : `오류 ${unread}`}
      </button> : null}
    </span>
    {open ? <ErrorDialog root={root} listing={listing} readError={readError} initialId={open.id} reload={reload}
      close={close} openSettings={(tab) => { close(); openSettings(tab) }} leaveForError={leaveForError} /> : null}
  </>
}
