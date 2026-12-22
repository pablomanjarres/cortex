import {
  applyWorkHoursCommand,
  emptyWorkHoursState,
  type WorkHoursCommand,
  type WorkHoursState,
} from './work-hours-model.js'

export interface WorkHoursStore {
  read: () => Promise<WorkHoursState | null>
  write: (state: WorkHoursState) => Promise<void>
}

/** Serializes the whole read, transition, write cycle, then announces the committed result. */
export class WorkHoursService {
  private sequence: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly store: WorkHoursStore,
    private readonly onCommitted: (state: WorkHoursState) => void = () => {},
    private readonly platform: string = process.platform,
  ) {}

  /** Runs after every command already waiting, so nothing else writes the record meanwhile. */
  exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.sequence.then(operation, operation)
    this.sequence = result.then(() => undefined, () => undefined)
    return result
  }

  command(command: WorkHoursCommand, now = new Date().toISOString()): Promise<WorkHoursState> {
    return this.exclusive(async () => {
      const current = await this.store.read() ?? emptyWorkHoursState()
      const applied = applyWorkHoursCommand(current, command, now)
      const started = applied.active && applied.active.id !== current.active?.id
      const next = started ? { ...applied, active: { ...applied.active!, startedOn: this.platform } } : applied
      await this.store.write(next)
      this.onCommitted(next)
      return next
    })
  }

  load(): Promise<WorkHoursState> {
    return this.exclusive(async () => {
      const state = await this.store.read() ?? emptyWorkHoursState()
      this.onCommitted(state)
      return state
    })
  }

  /** Closes a timer this desktop left open. One started on the paired desktop may still be running there. */
  restore(now = new Date().toISOString()): Promise<WorkHoursState> {
    return this.exclusive(async () => {
      const current = await this.store.read() ?? emptyWorkHoursState()
      if (!current.active || current.active.interrupted || (current.active.startedOn ?? 'darwin') !== this.platform) {
        this.onCommitted(current)
        return current
      }
      const next = applyWorkHoursCommand(current, { type: 'mark-interrupted' }, now)
      await this.store.write(next)
      this.onCommitted(next)
      return next
    })
  }
}
