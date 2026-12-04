/**
 * The types a lineup works with: options, task specs and handles, snapshots,
 * outcomes and events. Type parameters keep one order throughout: `P` for a
 * task's progress, `M` for its meta, `A` for the value its `run` produces.
 *
 * @module
 */

/**
 * Options for {@link createLineup}.
 *
 * @category Lineup
 * @example
 * const options: LineupOptions = { concurrency: 2, retainSettled: 50 }
 */
export type LineupOptions = {
  /**
   * How many tasks may run at once across the whole lineup: a positive
   * integer, or `Infinity` for no limit. Defaults to `1`.
   */
  readonly concurrency?: number
  /**
   * How many settled tasks are kept for {@link Lineup.get}, oldest dropped
   * first: a non-negative integer. Defaults to `100`.
   */
  readonly retainSettled?: number
  /**
   * The retry policy for tasks whose spec sets none. Defaults to no retries.
   */
  readonly retry?: RetryPolicy
  /**
   * How long one attempt of a task may run, in milliseconds, for tasks whose
   * spec sets none: a positive integer up to 2147483647 (about 24.8 days,
   * the longest `setTimeout` waits), or `Infinity` for no limit. Defaults to
   * `Infinity`.
   */
  readonly timeoutMs?: number
}

/**
 * How a task tries again after a failed attempt. A retry is another attempt
 * of the same task: same id, same handle, one `done` and one `settled` event.
 * A cancelled task is never retried.
 *
 * `retries` counts retries, not attempts, as p-retry does: `retries: 2` means
 * up to three attempts.
 *
 * @category Retries
 * @example
 * const policy: RetryPolicy = {
 *   retries: 3,
 *   delayMs: backoff({ initialMs: 500, maxMs: 10_000 }),
 *   retryIf: (error) => !(error instanceof TypeError),
 * }
 */
export type RetryPolicy = {
  /** How many times to retry after the first attempt: a non-negative integer. */
  readonly retries: number
  /**
   * How long to wait before the next attempt, in milliseconds: a non-negative
   * number up to 2147483647 (about 24.8 days, the longest `setTimeout`
   * waits), or a function given the number of the attempt that just failed
   * and its error. Defaults to `backoff()` with its defaults: 1 s, doubling,
   * capped at 30 s, with full jitter.
   *
   * If the function throws, or returns anything but a number in that range,
   * the task settles as `failed` with that error, or a `TypeError` naming
   * the value, rather than the attempt's error.
   */
  readonly delayMs?: number | ((attempt: number, error: unknown) => number)
  /**
   * Whether to retry after this failure, given the error and the number of
   * the attempt that just failed. Defaults to retrying every failure. If it
   * returns `false` the task settles as `failed` at once; if it throws, the
   * task settles as `failed` with what it threw.
   */
  readonly retryIf?: (error: unknown, attempt: number) => boolean
}

/**
 * Options for `backoff`: an exponential delay with a cap and, by default,
 * full jitter.
 *
 * @category Retries
 * @example
 * const options: BackoffOptions = { initialMs: 250, factor: 3, maxMs: 5_000 }
 */
export type BackoffOptions = {
  /**
   * The delay after the first attempt, before jitter, in milliseconds: a
   * non-negative finite number. Defaults to `1000`.
   */
  readonly initialMs?: number
  /**
   * How much the delay grows with each attempt: a finite number of at least
   * 1. Defaults to `2`.
   */
  readonly factor?: number
  /**
   * The most the delay can be, before jitter, in milliseconds: a non-negative
   * number or `Infinity`. Below `initialMs` is allowed; the cap wins.
   * Defaults to `30000`.
   */
  readonly maxMs?: number
  /**
   * Whether to pick a random delay between 0 and the capped value ("full
   * jitter"), so many tasks failing together don't retry together. Defaults
   * to `true`.
   */
  readonly jitter?: boolean
}

/**
 * Options for closing a lineup. With none, every task already added runs to
 * the end, retries included; these two make it go faster.
 *
 * @category Lineup
 * @example
 * process.on('SIGTERM', () => {
 *   void lineup.close({ cancelWaiting: true, abortAfterMs: 20_000 })
 * })
 */
export type CloseOptions = {
  /**
   * Cancel every waiting task at once, with `started: false`, and settle
   * every task waiting to retry with its last attempt's failure. Defaults to
   * `false`.
   */
  readonly cancelWaiting?: boolean
  /**
   * After this many milliseconds, abort the signals of tasks still running,
   * which then settle as `cancelled`, and end what still waits as
   * `cancelWaiting` does: a waiting task is cancelled, and a task waiting to
   * retry settles with its last attempt's failure. A non-negative integer up
   * to 2147483647 (about 24.8 days, the longest `setTimeout` waits), or
   * `Infinity` for no deadline. Defaults to `Infinity`.
   */
  readonly abortAfterMs?: number
}

/**
 * What a task receives when it starts.
 *
 * @category Tasks
 * @example
 * const run = async ({ id, signal, report }: TaskContext<number>) => {
 *   report(0)
 *   const res = await fetch(`/api/jobs/${id}`, { signal })
 *   report(100)
 *   return res.ok
 * }
 */
export type TaskContext<P> = {
  /** The task's id. */
  readonly id: string
  /** Which attempt this is, counted from 1. */
  readonly attempt: number
  /**
   * Aborted when the task is cancelled, or when this attempt times out, with
   * a `DOMException` named `TimeoutError` as its reason. Each attempt gets
   * its own. Pass it on to `fetch` and the like.
   */
  readonly signal: AbortSignal
  /**
   * Record the task's latest progress. The value is kept on the task's
   * snapshot and sent to listeners as a `progress` event. Calls from an
   * attempt that is no longer running (one that failed or timed out), or
   * after the task has settled, are ignored.
   */
  readonly report: (progress: P) => void
}

/**
 * A task to add to a lineup.
 *
 * @category Tasks
 * @example
 * const spec: TaskSpec<number, { file: string }, number> = {
 *   id: 'import-2026-12',
 *   key: 'imports',
 *   meta: { file: 'december.csv' },
 *   run: async ({ signal, report }) => importRows('december.csv', { signal, onRow: report }),
 * }
 */
export type TaskSpec<P, M, A> = {
  /**
   * The task's id. Defaults to the next free `task-<n>` of this lineup. No
   * two tasks the lineup holds, waiting, running or settled and kept, may
   * share an id.
   */
  readonly id?: string
  /**
   * Tasks with the same key never run at the same time. A waiting task whose
   * key is busy is passed over, so it doesn't hold up the tasks behind it.
   */
  readonly key?: string
  /** Data of the caller's own, carried on the task's snapshots and events. */
  readonly meta?: M
  /**
   * How the task tries again after a failed attempt. Overrides the lineup's
   * `retry`.
   */
  readonly retry?: RetryPolicy
  /**
   * How long one attempt may run, in milliseconds: a positive integer up to
   * 2147483647 (about 24.8 days, the longest `setTimeout` waits), or
   * `Infinity` for no limit. Overrides the lineup's `timeoutMs`. An attempt
   * still running then has its signal aborted with a `DOMException` named
   * `TimeoutError`, and fails with that error, as `fetch` does, so it is
   * retried if the task's `retry` policy allows.
   *
   * The timed-out attempt is abandoned, not awaited: its slot and key are
   * freed at once, and whatever it does later (`report`, its result) is
   * ignored. If `run` ignores its signal, it may still be holding an outside
   * resource when the next attempt, or another task with the same key,
   * starts.
   */
  readonly timeoutMs?: number
  /**
   * Waiting tasks with a higher priority start first: a finite number.
   * Defaults to `0`, so a negative priority goes behind ordinary tasks.
   * Equal priorities start in the order they were added, as in p-queue.
   *
   * Keys and pauses still apply: a high-priority task whose key is busy is
   * passed over. A task whose retry has come due starts ahead of every
   * waiting task, whatever their priority, since it was admitted first.
   */
  readonly priority?: number
  /**
   * The work. It may return a value or a promise, and is called once for
   * each attempt. If it throws or rejects, the attempt fails: the task is
   * retried if its `retry` policy allows, and otherwise `failed` with that
   * error. If its signal was aborted before it settles, the task is
   * `cancelled`, is not retried, and what it returned is dropped.
   */
  readonly run: (context: TaskContext<P>) => A | PromiseLike<A>
}

/**
 * Where a task stands.
 *
 * @category Tasks
 * @example
 * const finished = (status: TaskStatus) =>
 *   status !== 'queued' && status !== 'running'
 */
export type TaskStatus =
  'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'

/**
 * How a task ended. A handle's `done` resolves to one and never rejects.
 *
 * `cancelled` carries the reason its signal was aborted with, and whether the
 * task had started.
 *
 * @category Tasks
 * @example
 * const outcome = await handle.done
 * if (outcome.status === 'succeeded') console.log(outcome.value)
 * else if (outcome.status === 'failed') console.error(outcome.error)
 * else console.log(outcome.started ? 'stopped' : 'never started')
 */
export type Outcome<A> =
  | { readonly status: 'succeeded'; readonly value: A }
  | { readonly status: 'failed'; readonly error: unknown }
  | {
      readonly status: 'cancelled'
      readonly reason: unknown
      readonly started: boolean
    }

/**
 * A plain-data picture of a task at one moment. Values that don't apply yet
 * are `undefined`. Times are milliseconds since the epoch.
 *
 * @category Tasks
 * @example
 * const task = lineup.get('import-2026-12')
 * if (task?.status === 'queued') console.log(`Place ${task.position} in line`)
 */
export type TaskSnapshot<P, M> = {
  /** The task's id. */
  readonly id: string
  /** The task's key, if it has one. */
  readonly key: string | undefined
  /** The meta the task was added with. */
  readonly meta: M | undefined
  /** Where the task stands. */
  readonly status: TaskStatus
  /** For a waiting task, its place in the queue counted from 1. */
  readonly position: number | undefined
  /** The last value the task reported. */
  readonly progress: P | undefined
  /**
   * The attempt running or last run, counted from 1, or `undefined` until
   * the first attempt starts.
   */
  readonly attempt: number | undefined
  /** While the task waits to retry, when its next attempt is due. */
  readonly retryAt: number | undefined
  /** The task's priority: waiting tasks with a higher one start first. */
  readonly priority: number
  /** The group the task belongs to, if any. */
  readonly groupId: string | undefined
  /** When the task was added. */
  readonly queuedAt: number
  /** When the task started. */
  readonly startedAt: number | undefined
  /** When the task settled. */
  readonly settledAt: number | undefined
}

/**
 * What {@link Lineup.add} returns: the task's id, its outcome, and a way to
 * cancel it.
 *
 * @category Tasks
 * @example
 * const handle = lineup.add({ run: () => 42 })
 * handle.cancel()
 * const outcome = await handle.done // cancelled, started: false
 */
export type TaskHandle<A> = {
  /** The task's id. */
  readonly id: string
  /** Resolves to the task's outcome when it settles. Never rejects. */
  readonly done: Promise<Outcome<A>>
  /**
   * Cancel this task, as {@link Lineup.cancel} does. Once the task has
   * settled, or been dropped from the lineup, it answers `unknown`, even if
   * another task has since taken the same id.
   */
  readonly cancel: () => CancelResult
}

/**
 * What a cancel did: `removed` a task not running an attempt (one waiting
 * to start, or waiting to retry), `signalled` a running one by aborting its
 * signal, or found no waiting or running task (`unknown`).
 *
 * @category Tasks
 * @example
 * if (lineup.cancel(id) === 'unknown') console.log('Nothing to cancel')
 */
export type CancelResult = 'removed' | 'signalled' | 'unknown'

/**
 * What a lineup tells its listeners. For each task, `queued` comes first,
 * then `started`, any `progress`, and `settled` last. A task cancelled while
 * waiting goes from `queued` to `settled`.
 *
 * Each attempt sends its own `started`. Between a failed attempt and the
 * next, the task sends `retrying`, with the attempt's error and when the next
 * attempt is due; its status stays `running` meanwhile.
 *
 * @category Events
 * @example
 * const describe = (event: LineupEvent<number, undefined>) =>
 *   event.type === 'progress'
 *     ? `${event.task.id}: ${event.progress}%`
 *     : `${event.task.id}: ${event.type}`
 */
export type LineupEvent<P, M> =
  | {
      readonly type: 'queued' | 'started'
      readonly task: TaskSnapshot<P, M>
    }
  | {
      readonly type: 'progress'
      readonly task: TaskSnapshot<P, M>
      readonly progress: P
    }
  | {
      readonly type: 'retrying'
      readonly task: TaskSnapshot<P, M>
      /** Why the attempt just made failed. */
      readonly error: unknown
      /** When the next attempt is due, in milliseconds since the epoch. */
      readonly retryAt: number
    }
  | {
      readonly type: 'settled'
      readonly task: TaskSnapshot<P, M>
      readonly outcome: Outcome<unknown>
    }

/**
 * A function that receives a lineup's events.
 *
 * If a listener throws, the other listeners and the lineup carry on, and the
 * error is re-thrown in a microtask so it surfaces as an uncaught error, as
 * with `EventTarget`.
 *
 * @category Events
 * @example
 * const log: LineupListener<unknown, undefined> = (event) =>
 *   console.log(event.type, event.task.id)
 */
export type LineupListener<P, M> = (event: LineupEvent<P, M>) => void

/**
 * A lineup: an in-process queue that knows every task it holds by id.
 *
 * @category Lineup
 * @example
 * const lineup: Lineup<number, { label: string }> = createLineup({ concurrency: 2 })
 */
export type Lineup<P, M> = {
  /**
   * Add a task to the queue, behind every waiting task of equal or higher
   * priority: at the end, unless priorities are in use. It starts once
   * there is room under the concurrency limit, no task with its key is
   * running and neither it nor the lineup is paused, never before `add`
   * returns.
   *
   * @param spec - The task: its `run`, and optionally `id`, `key`, `meta`,
   * `retry`, `timeoutMs` and `priority`.
   * @returns A handle with the task's id, its outcome and `cancel`.
   * @throws Error if the lineup is closed, or already holds a task with the
   * spec's id.
   * @throws TypeError naming the option and the value it got, if the spec's
   * `retry` is not a valid {@link RetryPolicy}, its `timeoutMs` is not a
   * positive integer up to 2147483647 or `Infinity`, or its `priority` is
   * not a finite number.
   */
  readonly add: <A>(spec: TaskSpec<P, M, A>) => TaskHandle<A>
  /**
   * Cancel a task by id. A waiting task is removed and settles as
   * `cancelled` at once, with `started: false`. A task waiting to retry
   * settles the same way, with `started: true`. A running task's signal is
   * aborted; it settles as `cancelled` when its `run` returns or throws, or,
   * if its attempt has a timeout and `run` ignores the signal, when the
   * attempt times out. Either way it is not retried.
   *
   * @param id - The task's id.
   * @returns `removed`, `signalled`, or `unknown` if no waiting or running
   * task has this id.
   */
  readonly cancel: (id: string) => CancelResult
  /**
   * A snapshot of the task with this id, while the lineup holds it.
   *
   * @param id - The task's id.
   * @returns The task's snapshot, or `undefined` if the lineup doesn't hold
   * it: it was never added, or it settled and has been dropped.
   */
  readonly get: (id: string) => TaskSnapshot<P, M> | undefined
  /**
   * Snapshots of the tasks running an attempt, in the order they started,
   * then of those waiting to retry, in the order they began waiting, then of
   * the waiting tasks, in queue order. Settled tasks are found with `get`.
   *
   * @returns A new array of snapshots; changing it changes nothing in the
   * lineup.
   */
  readonly snapshot: () => TaskSnapshot<P, M>[]
  /**
   * Whether a task with this key is waiting or running.
   *
   * @param key - The key to look for.
   * @returns `true` if a waiting or running task has the key.
   */
  readonly isActive: (key: string) => boolean
  /**
   * Listen to the lineup's events. Listeners are a set, as with
   * `EventTarget`: subscribing the same function twice delivers each event
   * to it once, and a listener removed during an event is not called for it.
   *
   * @param listener - The function to call with each event.
   * @returns A function that removes the listener.
   */
  readonly subscribe: (listener: LineupListener<P, M>) => () => void
  /**
   * Run a set of tasks in series or in parallel, and settle them as one.
   *
   * The group adds each spec to this lineup when its turn comes, so the
   * lineup's concurrency and keys apply to group tasks as to any other, and
   * a parallel group's `limit` can only narrow them. A task without an id of
   * its own gets `<groupId>:<index>`, its 0-based place in `specs`; every
   * group task carries `groupId` on its snapshots and events.
   *
   * Every id is checked before anything is added. A spec whose id is taken
   * later, before its turn comes, is `failed` with the `Error` and is not
   * added. The group is `cancelled` if its own `cancel()` was called;
   * otherwise `succeeded` if every task succeeded, and `failed` if not.
   *
   * @param options - How the group runs: `mode`, and optionally `id`,
   * `limit` and `onFailure`.
   * @param specs - The tasks, in order.
   * @returns A handle with the group's id, its outcome and `cancel`.
   * @throws Error if the lineup is closed.
   * @throws TypeError naming the option and the value it got, if an option
   * is invalid, `specs` is not an array, or a spec's `retry`, `timeoutMs`
   * or `priority` is invalid, as for `add`. Every spec is checked before any
   * is added.
   * @throws Error naming the id, if an unsettled group already has the
   * group's id, two specs share an id, the lineup already holds a spec's
   * id, or another unsettled group has yet to add a spec with that id.
   */
  readonly group: (
    options: GroupOptions,
    specs: readonly TaskSpec<P, M, unknown>[]
  ) => GroupHandle
  /**
   * Stop taking new work and let the work already added finish, as Node's
   * `server.close()` does. Afterwards `add` and `group` throw. Tasks already
   * added still run, and a group created before `close` keeps adding its
   * specs.
   *
   * `cancelWaiting` and `abortAfterMs` make it go faster; a SIGTERM handler
   * would typically pass both. When either stops a group, the specs it never
   * added are `skipped`, and the group is `failed`, since it was not
   * cancelled itself.
   *
   * `close` doesn't resume a paused lineup or key: tasks held back by a
   * pause keep it from finishing until `resume`, `cancelWaiting` or the
   * deadline.
   *
   * Calling `close` again returns the same promise and applies the new
   * call's options to what remains, so a later call can tighten an earlier
   * one. A later deadline never extends an earlier one.
   *
   * @param options - Optionally `cancelWaiting` and `abortAfterMs`.
   * @returns A promise that resolves once every task has settled and every
   * group has finished. Never rejects.
   * @throws TypeError naming the option and the value it got, if
   * `cancelWaiting` is not a boolean or `abortAfterMs` is not a non-negative
   * integer up to 2147483647 or `Infinity`. The call then changes nothing: a
   * lineup not yet closed is left open.
   */
  readonly close: (options?: CloseOptions) => Promise<void>
  /**
   * Whether {@link Lineup.close} has been called.
   *
   * @returns `true` once the lineup is closed.
   */
  readonly isClosed: () => boolean
  /**
   * Wait until the lineup has nothing to do, as p-queue's `onIdle` does.
   *
   * @returns A promise that resolves once no task is waiting or running and
   * no group has specs still to add, or at once if that is already so.
   * Never rejects.
   */
  readonly onIdle: () => Promise<void>
  /**
   * Stop waiting tasks from starting: all of them, or with a key, those
   * with that key, as p-queue's `pause` does for the whole queue. Tasks
   * already running carry on. A paused task is passed over, so tasks behind
   * it still start, and a retry that comes due while paused waits at the
   * front until resumed.
   *
   * A pause is a switch, not a count: pausing twice and resuming once
   * resumes. A paused lineup with waiting tasks keeps `onIdle` pending, and
   * `close` resolves only after `resume`, `cancelWaiting` or its deadline.
   *
   * @param key - Pause only tasks with this key. Leave it out to pause the
   * whole lineup.
   */
  readonly pause: (key?: string) => void
  /**
   * Undo a {@link Lineup.pause}: of the whole lineup, or with a key, of that
   * key. Waiting tasks start in a microtask, as after `add`. Resuming what
   * isn't paused does nothing.
   *
   * @param key - Resume this key's pause. Leave it out to resume the whole
   * lineup; a key paused on its own stays paused.
   */
  readonly resume: (key?: string) => void
  /**
   * Whether the whole lineup is paused, or with a key, whether that key is.
   * Each answer reports one switch: `isPaused('k')` is `false` for a key not
   * paused on its own, even while the whole lineup is.
   *
   * @param key - The key to ask about. Leave it out to ask about the whole
   * lineup.
   * @returns `true` if that switch is paused.
   */
  readonly isPaused: (key?: string) => boolean
}

/**
 * Options for a group of tasks.
 *
 * @category Groups
 * @example
 * const nightly: GroupOptions = { id: 'nightly', mode: 'parallel', limit: 3, onFailure: 'stop' }
 */
export type GroupOptions = {
  /**
   * The group's id. Defaults to the next free `group-<n>` of this lineup. No
   * two unsettled groups in a lineup may share an id. A group task without
   * an id of its own gets `<groupId>:<index>`, its 0-based place in the specs.
   */
  readonly id?: string
  /**
   * `series` adds each task only after the one before it has settled.
   * `parallel` adds tasks while fewer than `limit` of them are unsettled.
   */
  readonly mode: 'series' | 'parallel'
  /**
   * For a parallel group, how many of its tasks may be in the lineup, waiting
   * or running, at once: a positive integer or `Infinity`. Defaults to
   * `Infinity`, so only the lineup's concurrency and keys hold the group back.
   * Not allowed with `mode: 'series'`.
   */
  readonly limit?: number
  /**
   * What a failed task does to the rest of the group. `continue` runs every
   * task; `stop` adds no more tasks, and those never added are `skipped`.
   * Defaults to `continue`. A task cancelled on its own does not stop the
   * group.
   */
  readonly onFailure?: 'continue' | 'stop'
}

/**
 * How one spec of a group ended: its task's {@link Outcome}, or `skipped` if
 * the group never added it, because it stopped after a failure, was
 * cancelled, or its lineup was closed with `cancelWaiting` or reached its
 * `abortAfterMs` deadline.
 *
 * @category Groups
 * @example
 * const label = (outcome: GroupTaskOutcome) =>
 *   outcome.status === 'skipped' ? 'not run' : outcome.status
 */
export type GroupTaskOutcome = Outcome<unknown> | { readonly status: 'skipped' }

/**
 * How a group ended, with the outcome of each spec in the order the specs
 * were given.
 *
 * The group is `cancelled` if its own `cancel()` was called before it
 * settled; otherwise `succeeded` if every task succeeded, and `failed` if any
 * did not.
 *
 * @category Groups
 * @example
 * const { status, outcomes } = await group.done
 * const failures = outcomes.filter((outcome) => outcome.status === 'failed')
 * console.log(status, `${failures.length} failed`)
 */
export type GroupOutcome = {
  /** How the group as a whole ended. */
  readonly status: 'succeeded' | 'failed' | 'cancelled'
  /** Each spec's outcome, in spec order. */
  readonly outcomes: readonly GroupTaskOutcome[]
}

/**
 * What a group returns: its id, its outcome, and a way to cancel it.
 *
 * @category Groups
 * @example
 * const group = lineup.group({ mode: 'series' }, [first, second, third])
 * stopButton.onclick = () => group.cancel()
 * const { status } = await group.done
 */
export type GroupHandle = {
  /** The group's id. */
  readonly id: string
  /**
   * Resolves to the group's outcome once every task it added has settled.
   * Never rejects.
   */
  readonly done: Promise<GroupOutcome>
  /**
   * Cancel the group: remove its waiting tasks, abort its running ones, and
   * mark specs it never added as `skipped`.
   *
   * @returns `true` if the group was still going and is now cancelling;
   * `false` if it had already settled or been cancelled.
   */
  readonly cancel: () => boolean
}
