import type { EffectSendEntry } from '../../shared/api'

interface EffectSendDialogProps {
  root: string
  title: string
  entries: EffectSendEntry[]
  defaultGameId?: string | null
  onClose: () => void
  onEdit: (assetId: string) => void
  onSent?: () => void
}

export function EffectSendDialog(props: EffectSendDialogProps): React.JSX.Element {
  return <h2>{props.title}</h2>
}
