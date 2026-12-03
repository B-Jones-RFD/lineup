/**
 * The lineup itself: `createLineup` and the queue it runs.
 *
 * @module
 */

import type {
  CancelResult,
  Lineup,
  LineupEvent,
  LineupListener,
  LineupOptions,
  Outcome,
  TaskContext,
  TaskHandle,
  TaskSnapshot,
  TaskSpec,
  TaskStatus,
} from './types.js'
import { checkGroupOptions, runGroup } from './group.js'
import { show } from './show.js'

// One at a time unless the caller asks for more: the safest default for work
// that writes, and what the job runner this came from did.
const DEFAULT_CONCURRENCY = 1

// Enough settled tasks for a status page to show what just finished, without
// letting a long-lived lineup grow without bound.
const DEFAULT_RETAIN_SETTLED = 100

/** A task as the lineup holds it. */
type Entry<P, M> = {
  readonly id: string
  readonly key: string | undefined
  readonly meta: M | undefined
  readonly groupId: string | undefined
  // The spec itself, so `run` is called on it and keeps it as `this`.
  readonly spec: TaskSpec<P, M, unknown>
  readonly controller: AbortController
  readonly resolve: (outcome: Outcome<unknown>) => void
  readonly queuedAt: number
  status: TaskStatus
  progress: P | undefined
  startedAt: number | undefined
  settledAt: number | undefined
}

/**
 * Create a lineup: an in-process queue that runs tasks at most `concurrency`
 * at a time, in the order they were added, and knows each one by id.
 *
 * Tasks with the same `key` never run at once; a waiting task whose key is
 * busy is passed over until the key is free. Every task ends in an
 * {@link Outcome}: its handle's `done` resolves and never rejects, unlike
 * p-queue's `add`, so a caller who only watches events is spared unhandled
 * rejections.
 *
 * The lineup lives in memory. Waiting and running tasks are lost when the
 * process or page goes away; to keep a record, save what listeners receive.
 *
 * @typeParam P - What tasks report as progress.
 * @typeParam M - The meta tasks carry.
 * @param options - The concurrency limit and how many settled tasks to keep.
 * @returns A new, empty lineup.
 * @throws TypeError if `concurrency` is not a positive integer or `Infinity`,
 * or `retainSettled` is not a non-negative integer. The message names the
 * option and the value it got.
 * @category Lineup
 *
 * @example
 * const lineup = createLineup<number, { file: string }>({ concurrency: 2 })
 *
 * lineup.subscribe((event) => {
 *   if (event.type === 'progress') console.log(event.task.id, event.progress)
 * })
 *
 * const handle = lineup.add({
 *   key: 'imports',
 *   meta: { file: 'december.csv' },
 *   run: async ({ signal, report }) => {
 *     const res = await fetch('/api/import/december.csv', { method: 'POST', signal })
 *     report(100)
 *     return res.status
 *   },
 * })
 *
 * const outcome = await handle.done
 * if (outcome.status === 'failed') console.error(outcome.error)
 */
export function createLineup<P = unknown, M = undefined>(
  options?: LineupOptions
): Lineup<P, M> {
  const concurrency = checkConcurrency(options?.concurrency)
  const retainSettled = checkRetainSettled(options?.retainSettled)

  const waiting: Entry<P, M>[] = []
  const running = new Map<string, Entry<P, M>>()
  const busyKeys = new Set<string>()
  // Insertion order is settle order, so the first key is the oldest.
  const settled = new Map<string, Entry<P, M>>()
  const listeners = new Set<LineupListener<P, M>>()
  // Ids of groups that have not settled. A settled group's id is free again.
  const activeGroups = new Set<string>()
  // Ids of group specs not yet added, with the group that reserved each.
  // Generated ids skip them, and a new group can't claim them, so a group's
  // later specs keep the ids it checked.
  const reserved = new Map<string, string>()
  // Events raised while listeners are being called wait their turn, so every
  // listener sees each task's events in order.
  const pending: LineupEvent<P, M>[] = []
  let emitting = false
  let nextId = 1
  let nextGroupId = 1
  let pumpScheduled = false

  const find = (id: string): Entry<P, M> | undefined =>
    waiting.find((entry) => entry.id === id) ??
    running.get(id) ??
    settled.get(id)

  // Whether an id is taken: by a waiting or running task, or a settled one
  // still kept. Groups check their specs' ids with it before adding any.
  const isHeld = (id: string): boolean => find(id) !== undefined

  const freeId = (): string => {
    let id: string
    do id = `task-${nextId++}`
    while (isHeld(id) || reserved.has(id))
    return id
  }

  const freeGroupId = (): string => {
    let id: string
    do id = `group-${nextGroupId++}`
    while (activeGroups.has(id))
    return id
  }

  const snapshotOf = (entry: Entry<P, M>): TaskSnapshot<P, M> => {
    const at = entry.status === 'queued' ? waiting.indexOf(entry) : -1
    return {
      id: entry.id,
      key: entry.key,
      meta: entry.meta,
      status: entry.status,
      position: at === -1 ? undefined : at + 1,
      progress: entry.progress,
      groupId: entry.groupId,
      queuedAt: entry.queuedAt,
      startedAt: entry.startedAt,
      settledAt: entry.settledAt,
    }
  }

  // As with EventTarget, a listener that throws stops neither the others nor
  // the lineup; its error is re-thrown in a microtask, so it still surfaces.
  // A listener removed during an event is not called for it.
  const emit = (event: LineupEvent<P, M>): void => {
    pending.push(event)
    if (emitting) return
    emitting = true
    try {
      for (let next = pending.shift(); next; next = pending.shift()) {
        for (const listener of [...listeners]) {
          if (!listeners.has(listener)) continue
          try {
            listener(next)
          } catch (error) {
            queueMicrotask(() => {
              throw error
            })
          }
        }
      }
    } finally {
      emitting = false
    }
  }

  const settle = (entry: Entry<P, M>, outcome: Outcome<unknown>): void => {
    entry.status = outcome.status
    entry.settledAt = Date.now()
    if (retainSettled > 0) {
      settled.set(entry.id, entry)
      while (settled.size > retainSettled) {
        const oldest = settled.keys().next().value
        if (oldest === undefined) break
        settled.delete(oldest)
      }
    }
    entry.resolve(outcome)
    emit({ type: 'settled', task: snapshotOf(entry), outcome })
  }

  // Runs from a promise callback once `run` has settled, never inside pump.
  const finish = (entry: Entry<P, M>, outcome: Outcome<unknown>): void => {
    running.delete(entry.id)
    if (entry.key !== undefined) busyKeys.delete(entry.key)
    const { signal } = entry.controller
    // A request to stop always ends in `cancelled`, whatever run returned.
    settle(
      entry,
      signal.aborted
        ? { status: 'cancelled', reason: signal.reason, started: true }
        : outcome
    )
    pump()
  }

  const start = (entry: Entry<P, M>): void => {
    entry.status = 'running'
    entry.startedAt = Date.now()
    running.set(entry.id, entry)
    if (entry.key !== undefined) busyKeys.add(entry.key)
    emit({ type: 'started', task: snapshotOf(entry) })

    const context: TaskContext<P> = {
      id: entry.id,
      signal: entry.controller.signal,
      report: (progress) => {
        if (entry.status !== 'running') return
        entry.progress = progress
        emit({ type: 'progress', task: snapshotOf(entry), progress })
      },
    }
    // A synchronous throw is treated like a rejection, so either way the task
    // settles asynchronously as `failed` and frees its slot.
    let result: Promise<unknown>
    try {
      result = Promise.resolve(entry.spec.run(context))
    } catch (error) {
      result = Promise.reject(error)
    }
    result.then(
      (value) => finish(entry, { status: 'succeeded', value }),
      (error: unknown) => finish(entry, { status: 'failed', error })
    )
  }

  // Starts every waiting task there is room for. It looks for the next task
  // afresh each time, because listeners and tasks may add or cancel tasks
  // while it runs.
  function pump(): void {
    while (running.size < concurrency) {
      const at = waiting.findIndex(
        (entry) => entry.key === undefined || !busyKeys.has(entry.key)
      )
      if (at === -1) return
      const [entry] = waiting.splice(at, 1)
      if (entry) start(entry)
    }
  }

  // Tasks start in a microtask, so `add` returns its handle before any task
  // code runs, and tasks added together all queue before the first starts.
  const schedulePump = (): void => {
    if (pumpScheduled) return
    pumpScheduled = true
    queueMicrotask(() => {
      pumpScheduled = false
      pump()
    })
  }

  const cancelEntry = (entry: Entry<P, M>): CancelResult => {
    if (entry.status === 'queued') {
      const at = waiting.indexOf(entry)
      if (at === -1) return 'unknown'
      waiting.splice(at, 1)
      entry.controller.abort()
      settle(entry, {
        status: 'cancelled',
        reason: entry.controller.signal.reason,
        started: false,
      })
      return 'removed'
    }
    if (entry.status === 'running') {
      entry.controller.abort()
      return 'signalled'
    }
    return 'unknown'
  }

  // Adds a task to the end of the queue: `add` for tasks of its own, and
  // groups for theirs, with the group's id and the id it reserved.
  const enqueue = <A>(
    spec: TaskSpec<P, M, A>,
    groupId: string | undefined,
    reservedId?: string
  ): TaskHandle<A> => {
    const id = reservedId ?? spec.id ?? freeId()
    if (isHeld(id)) {
      throw new Error(`The lineup already holds a task with id "${id}"`)
    }
    let resolve!: (outcome: Outcome<A>) => void
    const done = new Promise<Outcome<A>>((r) => (resolve = r))
    const entry: Entry<P, M> = {
      id,
      key: spec.key,
      meta: spec.meta,
      groupId,
      spec: spec as TaskSpec<P, M, unknown>,
      controller: new AbortController(),
      // The entry is untyped in A; only this handle's `done` sees the value.
      resolve: resolve as (outcome: Outcome<unknown>) => void,
      queuedAt: Date.now(),
      status: 'queued',
      progress: undefined,
      startedAt: undefined,
      settledAt: undefined,
    }
    if (reservedId !== undefined) reserved.delete(reservedId)
    waiting.push(entry)
    emit({ type: 'queued', task: snapshotOf(entry) })
    schedulePump()
    return { id, done, cancel: () => cancelEntry(entry) }
  }

  return {
    add: (spec) => enqueue(spec, undefined),
    group: (options, specs) => {
      const checked = checkGroupOptions(options, specs)
      const groupId = checked.id ?? freeGroupId()
      if (activeGroups.has(groupId)) {
        throw new Error(
          `The lineup already has an unsettled group with id "${groupId}"`
        )
      }
      // Every id is checked before any task is added, so a mistake throws
      // here rather than surfacing later from a callback.
      const ids = specs.map((spec, index) => spec.id ?? `${groupId}:${index}`)
      ids.forEach((id, index) => {
        if (ids.indexOf(id) !== index) {
          throw new Error(`Two of the group's specs have the id "${id}"`)
        }
        if (isHeld(id)) {
          throw new Error(`The lineup already holds a task with id "${id}"`)
        }
        if (reserved.has(id)) {
          throw new Error(
            `Another unsettled group has a spec with id "${id}" still to add`
          )
        }
      })
      activeGroups.add(groupId)
      for (const id of ids) reserved.set(id, groupId)
      return runGroup({
        id: groupId,
        specs,
        ids,
        width: checked.width,
        stopOnFailure: checked.stopOnFailure,
        enqueue,
        onSettled: () => {
          activeGroups.delete(groupId)
          // Specs the group never added give their ids back.
          for (const id of ids) {
            if (reserved.get(id) === groupId) reserved.delete(id)
          }
        },
      })
    },
    cancel: (id) => {
      const entry = waiting.find((e) => e.id === id) ?? running.get(id)
      return entry ? cancelEntry(entry) : 'unknown'
    },
    get: (id) => {
      const entry = find(id)
      return entry && snapshotOf(entry)
    },
    snapshot: () => [...running.values(), ...waiting].map(snapshotOf),
    isActive: (key) =>
      busyKeys.has(key) || waiting.some((entry) => entry.key === key),
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

function checkConcurrency(value: unknown): number {
  if (value === undefined) return DEFAULT_CONCURRENCY
  if (value === Infinity || (Number.isInteger(value) && (value as number) > 0))
    return value as number
  throw new TypeError(
    `concurrency must be a positive integer or Infinity; got ${show(value)}`
  )
}

function checkRetainSettled(value: unknown): number {
  if (value === undefined) return DEFAULT_RETAIN_SETTLED
  if (Number.isInteger(value) && (value as number) >= 0) return value as number
  throw new TypeError(
    `retainSettled must be a non-negative integer; got ${show(value)}`
  )
}
