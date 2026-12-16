import type { ErrorAttempt } from './errorStore'
import { CodedError } from './errorCauses'

export type SendLocation = Pick<ErrorAttempt, 'target' | 'location' | 'picturePng'>

export class SendCheckError extends CodedError {
  constructor(message: string, readonly details: SendLocation = {}) {
    super(message, 'send-check')
  }
}
