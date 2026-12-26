/** Reasons a draft was not written, told apart by class. Only the main process sees the class: IPC keeps the message alone. */

/** The draft is no longer the one the caller read. */
export class StaleStageDraftError extends Error {}
/** The cells an edit starts from have other colours now. */
export class CellsChangedError extends Error {}
/** A confirm refused: its draft changed meanwhile, or a check blocks it. */
export class CommitRefusedError extends Error {}
/** A check whose draft was replaced while it ran. */
export class CheckSupersededError extends Error {}

/** An edit refused with a reason already worded for the person: the editor shows it as it is. */
export class EditRefusedError extends Error {}
