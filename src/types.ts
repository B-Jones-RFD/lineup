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
  /** Aborted when the task is cancelled. Pass it on to `fetch` and the like. */
  readonly signal: AbortSignal
  /**
   * Record the task's latest progress. The value is kept on the task's
   * snapshot and sent to listeners as a `progress` event. Calls after the
   * task has settled are ignored.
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
   * The work. It may return a value or a promise. If it throws or rejects,
   * the task is `failed` with that error; if its signal was aborted before it
   * settles, the task is `cancelled` and what it returned is dropped.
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
 * What a cancel did: `removed` a waiting task, `signalled` a running one by
 * aborting its signal, or found no waiting or running task (`unknown`).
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
   * Add a task to the end of the queue. It starts once there is room under
   * the concurrency limit and no task with its key is running, never before
   * `add` returns.
   *
   * @param spec - The task: its `run`, and optionally `id`, `key` and `meta`.
   * @returns A handle with the task's id, its outcome and `cancel`.
   * @throws Error if the lineup already holds a task with the spec's id.
   */
  readonly add: <A>(spec: TaskSpec<P, M, A>) => TaskHandle<A>
  /**
   * Cancel a task by id. A waiting task is removed and settles as
   * `cancelled` at once. A running task's signal is aborted; it settles as
   * `cancelled` when its `run` returns or throws.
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
   * Snapshots of the running tasks, in the order they started, then of the
   * waiting tasks, in queue order. Settled tasks are found with `get`.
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
   * @throws TypeError naming the option and the value it got, if an option
   * is invalid or `specs` is not an array.
   * @throws Error naming the id, if an unsettled group already has the
   * group's id, two specs share an id, the lineup already holds a spec's
   * id, or another unsettled group has yet to add a spec with that id.
   */
  readonly group: (
    options: GroupOptions,
    specs: readonly TaskSpec<P, M, unknown>[]
  ) => GroupHandle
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
 * the group never added it, because it stopped after a failure or was
 * cancelled.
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
