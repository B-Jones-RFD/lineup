/**
 * The lineup itself: `createLineup` and the queue it runs.
 *
 * @module
 */

import type {
  CancelResult,
  CloseOptions,
  Lineup,
  LineupEvent,
  LineupListener,
  LineupOptions,
  Outcome,
  RetryPolicy,
  TaskContext,
  TaskHandle,
  TaskSnapshot,
  TaskSpec,
  TaskStatus,
} from './types.js'
import { backoff } from './backoff.js'
import { checkGroupOptions, runGroup } from './group.js'
import { show } from './show.js'

// One at a time unless the caller asks for more: the safest default for work
// that writes, and what the job runner this came from did.
const DEFAULT_CONCURRENCY = 1

// Enough settled tasks for a status page to show what just finished, without
// letting a long-lived lineup grow without bound.
const DEFAULT_RETAIN_SETTLED = 100

// p-queue's default, so negative priorities go behind ordinary tasks.
const DEFAULT_PRIORITY = 0

// The longest delay `setTimeout` honours, 2^31 - 1 ms (about 24.8 days), in
// Node and in browsers. A longer one fires after about 1 ms, so the options
// that become timers are refused above it rather than firing at once.
const MAX_TIMER_MS = 2_147_483_647

/** A retry policy once checked, with its defaults filled in. */
type Retry = {
  readonly retries: number
  readonly delayMs: (attempt: number, error: unknown) => number
  readonly retryIf: (error: unknown, attempt: number) => boolean
}

/** One attempt of a task, while it runs. */
type Attempt = {
  readonly number: number
  // Aborted by the task's cancel, with the task's reason, or by its timeout,
  // with a `TimeoutError`. Each attempt gets a fresh one, so a timed-out
  // attempt's signal doesn't abort the next.
  readonly controller: AbortController
  timer: ReturnType<typeof setTimeout> | undefined
}

/** A task as the lineup holds it. */
type Entry<P, M> = {
  readonly id: string
  readonly key: string | undefined
  readonly meta: M | undefined
  readonly groupId: string | undefined
  // The spec itself, so `run` is called on it and keeps it as `this`.
  readonly spec: TaskSpec<P, M, unknown>
  // Aborted when someone asks the task to stop: a cancel or close's
  // deadline. Its reason is the `cancelled` outcome's.
  readonly controller: AbortController
  readonly resolve: (outcome: Outcome<unknown>) => void
  readonly queuedAt: number
  readonly priority: number
  // The spec's policy, or the lineup's; undefined for no retries.
  readonly retry: Retry | undefined
  // The spec's timeout per attempt, or the lineup's.
  readonly timeoutMs: number
  // The attempt running now, if any. An attempt that is no longer current
  // has been abandoned, and whatever it does later is ignored.
  current: Attempt | undefined
  status: TaskStatus
  progress: P | undefined
  attempt: number | undefined
  retryAt: number | undefined
  // While the task waits to retry: the failure it settles with if it never
  // gets another attempt, and the timer that makes it due.
  lastError: unknown
  retryTimer: ReturnType<typeof setTimeout> | undefined
  startedAt: number | undefined
  settledAt: number | undefined
}

/**
 * Create a lineup: an in-process queue that runs tasks at most `concurrency`
 * at a time, highest `priority` first and otherwise in the order they were
 * added, and knows each one by id.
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
 * @param options - The concurrency limit, how many settled tasks to keep,
 * and the default retry policy and timeout.
 * @returns A new, empty lineup.
 * @throws TypeError if `concurrency` is not a positive integer or `Infinity`,
 * `retainSettled` is not a non-negative integer, or `retry` is not a valid
 * {@link RetryPolicy}: `retries` a non-negative integer, `delayMs` a
 * non-negative number up to 2147483647 or a function, `retryIf` a function;
 * or if `timeoutMs` is not a positive integer up to 2147483647, or
 * `Infinity`. The message names the
 * option and the value it got. A spec's options, `priority` among them, are
 * checked by `add` and `group`.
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
  const defaultRetry = checkRetry(options?.retry)
  const defaultTimeoutMs = checkTimeoutMs(options?.timeoutMs) ?? Infinity

  const waiting: Entry<P, M>[] = []
  // Tasks running an attempt. Its size is what concurrency limits.
  const running = new Map<string, Entry<P, M>>()
  // Tasks between attempts. Each keeps its key busy but holds no slot, so a
  // long backoff blocks only tasks with the same key.
  const retrying = new Map<string, Entry<P, M>>()
  // Tasks in `retrying` whose delay has passed, in the order they came due.
  // They start before any waiting task: they were admitted first.
  const due: Entry<P, M>[] = []
  // Keys of tasks running an attempt or waiting to retry.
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
  // Two kinds of switch, each reported on its own by `isPaused`: the whole
  // lineup, and single keys.
  let pausedAll = false
  const pausedKeys = new Set<string>()
  // Set by `close`: `add` and `group` throw, but work already admitted runs.
  let closed = false
  // Set once `close` cancels waiting work: groups add no more specs, and no
  // task is retried.
  let stopped = false
  // The earliest `abortAfterMs` deadline asked for, while it is pending. The
  // handle's type comes from `setTimeout` because src/ is compiled twice: on
  // its own with src/globals.d.ts, where it is `unknown`, and with tests/
  // under @types/node, whose `clearTimeout` takes only its own `Timeout`.
  let deadline:
    | {
        readonly at: number
        readonly timer: ReturnType<typeof setTimeout>
      }
    | undefined
  let closing: Promise<void> | undefined
  const idleWaiters: (() => void)[] = []

  const find = (id: string): Entry<P, M> | undefined =>
    waiting.find((entry) => entry.id === id) ??
    running.get(id) ??
    retrying.get(id) ??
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
      attempt: entry.attempt,
      retryAt: entry.retryAt,
      priority: entry.priority,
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

  // A group with specs still to add counts as work: a series group has
  // nothing waiting or running between one task settling and the next being
  // added.
  const isIdle = (): boolean =>
    waiting.length === 0 &&
    running.size === 0 &&
    retrying.size === 0 &&
    activeGroups.size === 0

  // Called wherever work can end: a task settling, a group settling. Clears
  // the deadline, so a closed lineup leaves no timer behind and a Node
  // process can exit.
  const checkIdle = (): void => {
    if (!isIdle()) return
    if (deadline !== undefined) {
      clearTimeout(deadline.timer)
      deadline = undefined
    }
    for (const resolve of idleWaiters.splice(0)) resolve()
  }

  const whenIdle = (): Promise<void> =>
    isIdle()
      ? Promise.resolve()
      : new Promise((resolve) => {
          idleWaiters.push(() => resolve())
        })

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
    // After the event, since a listener may add work.
    checkIdle()
  }

  // After a failed attempt: how long to wait before the next one, or the
  // outcome to settle with. Caller code that throws, or a delay that is no
  // delay, fails the task with that error instead of the attempt's, so the
  // mistake shows rather than being retried or hidden.
  const planRetry = (
    entry: Entry<P, M>,
    error: unknown
  ): number | Outcome<unknown> => {
    const failed: Outcome<unknown> = { status: 'failed', error }
    const policy = entry.retry
    const attempt = entry.attempt ?? 1
    if (policy === undefined || attempt > policy.retries || stopped) {
      return failed
    }
    try {
      if (!policy.retryIf(error, attempt)) return failed
      const delay = policy.delayMs(attempt, error)
      if (isTimerDelay(delay)) return delay
      return {
        status: 'failed',
        error: new TypeError(
          `delayMs must return a non-negative number up to ${MAX_TIMER_MS}; got ${show(delay)}`
        ),
      }
    } catch (thrown) {
      return { status: 'failed', error: thrown }
    }
  }

  // The task keeps its key and its `running` status, but gives up its slot.
  // The timer is started before `retrying` is sent, so a listener that
  // cancels the task then also clears it.
  const waitToRetry = (
    entry: Entry<P, M>,
    error: unknown,
    delay: number
  ): void => {
    entry.lastError = error
    entry.retryAt = Date.now() + delay
    retrying.set(entry.id, entry)
    entry.retryTimer = setTimeout(() => {
      entry.retryTimer = undefined
      due.push(entry)
      pump()
    }, delay)
    emit({
      type: 'retrying',
      task: snapshotOf(entry),
      error,
      retryAt: entry.retryAt,
    })
  }

  // Takes a task out of the wait between attempts, freeing its key, before
  // it settles without another attempt.
  const leaveRetry = (entry: Entry<P, M>): void => {
    if (entry.retryTimer !== undefined) clearTimeout(entry.retryTimer)
    entry.retryTimer = undefined
    entry.retryAt = undefined
    retrying.delete(entry.id)
    const at = due.indexOf(entry)
    if (at !== -1) due.splice(at, 1)
    if (entry.key !== undefined) busyKeys.delete(entry.key)
  }

  // Ends an attempt: from a promise callback once its `run` has settled, or
  // from its timer when it times out, never inside pump. Only the current
  // attempt ends; the late result of one that timed out is dropped.
  const finish = (
    entry: Entry<P, M>,
    attempt: Attempt,
    outcome: Outcome<unknown>
  ): void => {
    if (entry.current !== attempt) return
    entry.current = undefined
    if (attempt.timer !== undefined) clearTimeout(attempt.timer)
    attempt.timer = undefined
    running.delete(entry.id)
    const settleFreeingKey = (final: Outcome<unknown>): void => {
      if (entry.key !== undefined) busyKeys.delete(entry.key)
      settle(entry, final)
    }
    const { signal } = entry.controller
    if (signal.aborted) {
      // A request to stop always ends in `cancelled`, whatever run returned,
      // and is never retried.
      settleFreeingKey({
        status: 'cancelled',
        reason: signal.reason,
        started: true,
      })
    } else if (outcome.status === 'failed') {
      const next = planRetry(entry, outcome.error)
      if (typeof next === 'number') waitToRetry(entry, outcome.error, next)
      else settleFreeingKey(next)
    } else {
      settleFreeingKey(outcome)
    }
    pump()
  }

  const start = (entry: Entry<P, M>): void => {
    // A due retry leaves the wait between attempts; its key is still busy.
    retrying.delete(entry.id)
    entry.retryAt = undefined
    entry.status = 'running'
    const attempt: Attempt = {
      number: (entry.attempt ?? 0) + 1,
      controller: new AbortController(),
      timer: undefined,
    }
    entry.attempt = attempt.number
    // Current before `started` is sent, so a listener can cancel it.
    entry.current = attempt
    // The first attempt's start, kept across retries.
    entry.startedAt ??= Date.now()
    running.set(entry.id, entry)
    if (entry.key !== undefined) busyKeys.add(entry.key)
    emit({ type: 'started', task: snapshotOf(entry) })

    // Started even if a listener has just cancelled the task: an attempt
    // that ignores its signal still ends at its timeout, as `cancelled`.
    if (entry.timeoutMs !== Infinity) {
      const { timeoutMs } = entry
      attempt.timer = setTimeout(() => {
        attempt.timer = undefined
        // As `AbortSignal.timeout()` does, so callers check
        // `error.name === 'TimeoutError'` as they would for `fetch`.
        const error = new DOMException(
          `Attempt ${attempt.number} of task "${entry.id}" timed out after ${timeoutMs} ms`,
          'TimeoutError'
        )
        attempt.controller.abort(error)
        finish(entry, attempt, { status: 'failed', error })
      }, timeoutMs)
    }

    const context: TaskContext<P> = {
      id: entry.id,
      attempt: attempt.number,
      signal: attempt.controller.signal,
      report: (progress) => {
        // Only the attempt running now may report: not one that has failed
        // or timed out and left a callback behind, nor a settled task.
        if (entry.current !== attempt) return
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
      (value) => finish(entry, attempt, { status: 'succeeded', value }),
      (error: unknown) => finish(entry, attempt, { status: 'failed', error })
    )
  }

  // Starts every waiting task there is room for. It looks for the next task
  // afresh each time, because listeners and tasks may add or cancel tasks
  // while it runs.
  function pump(): void {
    while (running.size < concurrency) {
      // A due retry already holds its key, so only a pause holds it back.
      const dueAt = due.findIndex(isUnpaused)
      if (dueAt !== -1) {
        const [retry] = due.splice(dueAt, 1)
        if (retry) start(retry)
        continue
      }
      const at = waiting.findIndex(
        (entry) =>
          isUnpaused(entry) &&
          (entry.key === undefined || !busyKeys.has(entry.key))
      )
      if (at === -1) return
      const [entry] = waiting.splice(at, 1)
      if (entry) start(entry)
    }
  }

  // Pauses hold back only tasks yet to start an attempt; running ones carry
  // on. A paused task is passed over, so it doesn't hold up those behind it.
  function isUnpaused(entry: Entry<P, M>): boolean {
    return !pausedAll && (entry.key === undefined || !pausedKeys.has(entry.key))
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
    // Between attempts the task has started, so it settles as `cancelled`
    // with `started: true`, and at once, since no attempt is running.
    if (retrying.get(entry.id) === entry) {
      leaveRetry(entry)
      entry.controller.abort()
      settle(entry, {
        status: 'cancelled',
        reason: entry.controller.signal.reason,
        started: true,
      })
      // Its key is free, so a task waiting for it may start.
      schedulePump()
      return 'removed'
    }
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
      signalStop(entry)
      return 'signalled'
    }
    return 'unknown'
  }

  // Asks a running task to stop: its own signal records the request, and the
  // attempt's signal, the one `run` holds, gets the same reason.
  function signalStop(entry: Entry<P, M>): void {
    entry.controller.abort()
    entry.current?.controller.abort(entry.controller.signal.reason)
  }

  // What `cancelWaiting` asks for, and what the deadline does to whatever
  // still waits. Groups are stopped first, so none adds a spec as its
  // waiting tasks are cancelled. A task waiting to retry settles with its
  // last attempt's failure: nobody asked it to stop, it ran out of time.
  const cancelWaiting = (): void => {
    stopped = true
    for (const entry of [...waiting]) cancelEntry(entry)
    for (const entry of [...retrying.values()]) {
      leaveRetry(entry)
      settle(entry, { status: 'failed', error: entry.lastError })
    }
  }

  // The deadline aborts with the default reason, an `AbortError`, as a
  // caller's own cancel does. Each task settles when its `run` returns.
  const passDeadline = (): void => {
    deadline = undefined
    cancelWaiting()
    for (const entry of [...running.values()]) signalStop(entry)
  }

  const close = (options?: CloseOptions): Promise<void> => {
    const checked = checkCloseOptions(options)
    closed = true
    if (checked.cancelWaiting) cancelWaiting()
    if (checked.abortAfterMs !== Infinity && !isIdle()) {
      const at = Date.now() + checked.abortAfterMs
      // Each call can bring the deadline forward, never push it back.
      if (deadline === undefined || at < deadline.at) {
        if (deadline !== undefined) clearTimeout(deadline.timer)
        deadline = {
          at,
          timer: setTimeout(passDeadline, checked.abortAfterMs),
        }
      }
    }
    // Once closed and idle, a lineup stays idle: nothing can be added.
    closing ??= whenIdle()
    return closing
  }

  const assertOpen = (): void => {
    if (closed) throw new Error('The lineup is closed')
  }

  // Adds a task to the queue, behind every waiting task of equal or higher
  // priority: `add` for tasks of its own, and groups for theirs, with the
  // group's id and the id it reserved. It doesn't check `closed`: a group
  // created before `close` keeps adding its specs.
  const enqueue = <A>(
    spec: TaskSpec<P, M, A>,
    groupId: string | undefined,
    reservedId?: string
  ): TaskHandle<A> => {
    const checked = checkSpec(spec)
    const retry = checked.retry ?? defaultRetry
    const timeoutMs = checked.timeoutMs ?? defaultTimeoutMs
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
      priority: checked.priority ?? DEFAULT_PRIORITY,
      retry,
      timeoutMs,
      current: undefined,
      status: 'queued',
      progress: undefined,
      attempt: undefined,
      retryAt: undefined,
      lastError: undefined,
      retryTimer: undefined,
      startedAt: undefined,
      settledAt: undefined,
    }
    if (reservedId !== undefined) reserved.delete(reservedId)
    // The queue is kept in priority order, highest first, so the task goes
    // before the first one with a lower priority: first in, first out among
    // equals, as in p-queue.
    const at = waiting.findIndex((other) => other.priority < entry.priority)
    if (at === -1) waiting.push(entry)
    else waiting.splice(at, 0, entry)
    emit({ type: 'queued', task: snapshotOf(entry) })
    schedulePump()
    return { id, done, cancel: () => cancelEntry(entry) }
  }

  return {
    add: (spec) => {
      assertOpen()
      return enqueue(spec, undefined)
    },
    group: (options, specs) => {
      assertOpen()
      const checked = checkGroupOptions(options, specs)
      // Every spec's options are checked before any task is added, as ids
      // are below.
      for (const spec of specs) checkSpec(spec)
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
        isStopped: () => stopped,
        onSettled: () => {
          activeGroups.delete(groupId)
          // Specs the group never added give their ids back.
          for (const id of ids) {
            if (reserved.get(id) === groupId) reserved.delete(id)
          }
          checkIdle()
        },
      })
    },
    close,
    isClosed: () => closed,
    pause: (key) => {
      if (key === undefined) pausedAll = true
      else pausedKeys.add(key)
    },
    // Tasks start in a microtask, as after `add`.
    resume: (key) => {
      if (key === undefined) pausedAll = false
      else pausedKeys.delete(key)
      schedulePump()
    },
    isPaused: (key) => (key === undefined ? pausedAll : pausedKeys.has(key)),
    onIdle: whenIdle,
    cancel: (id) => {
      const entry =
        waiting.find((e) => e.id === id) ?? running.get(id) ?? retrying.get(id)
      return entry ? cancelEntry(entry) : 'unknown'
    },
    get: (id) => {
      const entry = find(id)
      return entry && snapshotOf(entry)
    },
    snapshot: () =>
      [...running.values(), ...retrying.values(), ...waiting].map(snapshotOf),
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

function checkCloseOptions(options: CloseOptions | undefined): {
  readonly cancelWaiting: boolean
  readonly abortAfterMs: number
} {
  // A caller without TypeScript can pass anything, so read every option as
  // possibly missing and check it.
  const { cancelWaiting = false, abortAfterMs = Infinity }: CloseOptions =
    options ?? {}
  if (typeof cancelWaiting !== 'boolean') {
    throw new TypeError(
      `cancelWaiting must be a boolean; got ${show(cancelWaiting)}`
    )
  }
  if (
    abortAfterMs !== Infinity &&
    !(Number.isInteger(abortAfterMs) && isTimerDelay(abortAfterMs))
  ) {
    throw new TypeError(
      `abortAfterMs must be a non-negative integer up to ${MAX_TIMER_MS}, or Infinity; got ${show(abortAfterMs)}`
    )
  }
  return { cancelWaiting, abortAfterMs }
}

// Checks the options a spec adds to a task. `add` and `group` call it before
// adding anything.
function checkSpec(spec: {
  readonly retry?: unknown
  readonly timeoutMs?: unknown
  readonly priority?: unknown
}): {
  readonly retry: Retry | undefined
  readonly timeoutMs: number | undefined
  readonly priority: number | undefined
} {
  return {
    retry: checkRetry(spec.retry),
    timeoutMs: checkTimeoutMs(spec.timeoutMs),
    priority: checkPriority(spec.priority),
  }
}

function checkPriority(value: unknown): number | undefined {
  if (value === undefined) return undefined
  if (Number.isFinite(value)) return value as number
  throw new TypeError(`priority must be a finite number; got ${show(value)}`)
}

function checkTimeoutMs(value: unknown): number | undefined {
  if (value === undefined) return undefined
  if (
    value === Infinity ||
    (Number.isInteger(value) && (value as number) > 0 && isTimerDelay(value))
  )
    return value as number
  throw new TypeError(
    `timeoutMs must be a positive integer up to ${MAX_TIMER_MS}, or Infinity; got ${show(value)}`
  )
}

// Whether `setTimeout` waits this long, rather than firing at once.
function isTimerDelay(value: unknown): value is number {
  return typeof value === 'number' && value >= 0 && value <= MAX_TIMER_MS
}

function checkRetry(value: unknown): Retry | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'object' || value === null) {
    throw new TypeError(`retry must be an object; got ${show(value)}`)
  }
  // A caller without TypeScript can pass anything, so read every member as
  // possibly missing and check it.
  const { retries, delayMs, retryIf } = value as Partial<RetryPolicy>
  if (!(Number.isInteger(retries) && (retries as number) >= 0)) {
    throw new TypeError(
      `retries must be a non-negative integer; got ${show(retries)}`
    )
  }
  if (
    delayMs !== undefined &&
    typeof delayMs !== 'function' &&
    !isTimerDelay(delayMs)
  ) {
    throw new TypeError(
      `delayMs must be a non-negative number up to ${MAX_TIMER_MS}, or a function; got ${show(delayMs)}`
    )
  }
  if (retryIf !== undefined && typeof retryIf !== 'function') {
    throw new TypeError(`retryIf must be a function; got ${show(retryIf)}`)
  }
  return {
    retries: retries as number,
    delayMs:
      delayMs === undefined
        ? backoff()
        : typeof delayMs === 'number'
          ? () => delayMs
          : delayMs,
    // Every failure is retried unless the caller says otherwise.
    retryIf: retryIf ?? (() => true),
  }
}

function checkRetainSettled(value: unknown): number {
  if (value === undefined) return DEFAULT_RETAIN_SETTLED
  if (Number.isInteger(value) && (value as number) >= 0) return value as number
  throw new TypeError(
    `retainSettled must be a non-negative integer; got ${show(value)}`
  )
}
