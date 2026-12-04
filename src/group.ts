/**
 * Groups: a set of tasks a lineup runs in series or in parallel, and settles
 * as one. A group never runs tasks itself; it adds them to its lineup when
 * their turn comes, so the lineup's concurrency and keys still apply.
 *
 * @module
 */

import type {
  GroupHandle,
  GroupOptions,
  GroupOutcome,
  GroupTaskOutcome,
  TaskHandle,
  TaskSpec,
} from './types.js'
import { show } from './show.js'

// No cap of its own: a parallel group is held back only by the lineup's
// concurrency and keys unless the caller narrows it.
const DEFAULT_LIMIT = Infinity

// Run every spec unless the caller asks to stop, so one failure doesn't hide
// how the rest would have gone.
const DEFAULT_ON_FAILURE = 'continue'

/** A group's options once checked, with defaults filled in. */
export type CheckedGroupOptions = {
  readonly id: string | undefined
  /** How many of the group's tasks may be unsettled at once: 1 in series. */
  readonly width: number
  readonly stopOnFailure: boolean
}

/**
 * Check `group`'s arguments before anything is added.
 *
 * @throws TypeError naming the option and the value it got, for a `mode`
 * other than `series` or `parallel`, a `limit` with `series` or one that is
 * not a positive integer or `Infinity`, an `onFailure` other than `continue`
 * or `stop`, an `id` that is not a non-empty string, or `specs` that is not
 * an array.
 */
export function checkGroupOptions(
  options: GroupOptions,
  specs: unknown
): CheckedGroupOptions {
  // A caller without TypeScript can pass anything, so read every option as
  // possibly missing and check it.
  const {
    id,
    mode,
    limit,
    onFailure = DEFAULT_ON_FAILURE,
  }: Partial<GroupOptions> = options ?? {}
  if (mode !== 'series' && mode !== 'parallel') {
    throw new TypeError(
      `mode must be "series" or "parallel"; got ${show(mode)}`
    )
  }
  if (mode === 'series' && limit !== undefined) {
    throw new TypeError(
      `limit is only for parallel groups; got ${show(limit)} with mode "series"`
    )
  }
  // Only a missing limit takes the default: null is checked, and refused.
  const width =
    mode === 'series' ? 1 : limit === undefined ? DEFAULT_LIMIT : limit
  if (width !== Infinity && !(Number.isInteger(width) && width > 0)) {
    throw new TypeError(
      `limit must be a positive integer or Infinity; got ${show(limit)}`
    )
  }
  if (onFailure !== 'continue' && onFailure !== 'stop') {
    throw new TypeError(
      `onFailure must be "continue" or "stop"; got ${show(onFailure)}`
    )
  }
  if (id !== undefined && (typeof id !== 'string' || id === '')) {
    throw new TypeError(`id must be a non-empty string; got ${show(id)}`)
  }
  if (!Array.isArray(specs)) {
    throw new TypeError(`specs must be an array; got ${show(specs)}`)
  }
  return { id, width, stopOnFailure: onFailure === 'stop' }
}

/** What a group needs from its lineup. */
export type GroupRun<P, M> = {
  readonly id: string
  /** The specs, in order. */
  readonly specs: readonly TaskSpec<P, M, unknown>[]
  /** Each spec's id, given or generated, already checked. */
  readonly ids: readonly string[]
  readonly width: number
  readonly stopOnFailure: boolean
  /** Add a spec to the lineup as a task of this group. */
  readonly enqueue: (
    spec: TaskSpec<P, M, unknown>,
    groupId: string,
    id: string
  ) => TaskHandle<unknown>
  /**
   * Whether the lineup takes no more work from groups: it was closed with
   * `cancelWaiting`, or its deadline passed. The group then adds no more
   * specs, and those not yet added are skipped.
   */
  readonly isStopped: () => boolean
  /** Called once, when the group settles, so the lineup frees its id. */
  readonly onSettled: () => void
}

/**
 * Drive a group: add specs while fewer than `width` of its tasks are
 * unsettled, collect each outcome in spec order, and settle `done` once
 * every spec has an outcome.
 */
export function runGroup<P, M>(run: GroupRun<P, M>): GroupHandle {
  const {
    id,
    specs,
    ids,
    width,
    stopOnFailure,
    enqueue,
    isStopped,
    onSettled,
  } = run
  const outcomes: GroupTaskOutcome[] = []
  let next = 0
  let unsettled = 0
  // Set once the group adds no more specs; those not yet added are skipped.
  let stopped = false
  let cancelled = false
  let settled = false
  // Handles of the tasks added and not yet settled, for `cancel`.
  const live = new Set<TaskHandle<unknown>>()
  let resolve!: (outcome: GroupOutcome) => void
  const done = new Promise<GroupOutcome>((r) => (resolve = r))

  const record = (index: number, outcome: GroupTaskOutcome): void => {
    outcomes[index] = outcome
    // Only a failure stops the group: a task cancelled on its own does not.
    if (outcome.status === 'failed' && stopOnFailure) stopped = true
  }

  const settleIfDone = (): void => {
    if (settled || unsettled > 0) return
    if (next < specs.length && !stopped) return
    settled = true
    for (let index = next; index < specs.length; index++) {
      outcomes[index] = { status: 'skipped' }
    }
    onSettled()
    resolve({
      status: cancelled
        ? 'cancelled'
        : outcomes.every((outcome) => outcome.status === 'succeeded')
          ? 'succeeded'
          : 'failed',
      outcomes,
    })
  }

  // Each later spec is added from the settling task's callback, so it joins
  // the lineup's queue as any new task does, behind waiting work of equal or
  // higher priority, rather than jumping ahead of it.
  const fill = (): void => {
    while (!stopped && unsettled < width && next < specs.length) {
      // Asked each time, not once: the lineup can stop groups from a
      // listener while this loop is adding specs. A group stopped this way
      // is not cancelled, so it settles as `failed`.
      if (isStopped()) {
        stopped = true
        break
      }
      const index = next++
      const spec = specs[index] as TaskSpec<P, M, unknown>
      // Counted before it is added: adding sends `queued` to listeners, and
      // one may cancel the group before `enqueue` returns the handle.
      unsettled++
      let handle: TaskHandle<unknown>
      try {
        handle = enqueue(spec, id, ids[index] as string)
      } catch (error) {
        // Its id was taken after `group` returned. There is no caller to
        // throw to here, so the spec fails without being added.
        unsettled--
        record(index, { status: 'failed', error })
        continue
      }
      live.add(handle)
      // The group was cancelled while this task was being added.
      if (cancelled) handle.cancel()
      handle.done.then((outcome) => {
        live.delete(handle)
        unsettled--
        record(index, outcome)
        fill()
        settleIfDone()
      })
    }
  }

  fill()
  // An empty group has nothing to wait for, but still settles after `group`
  // returns, as every other group does.
  if (specs.length === 0) queueMicrotask(settleIfDone)

  return {
    id,
    done,
    // Each task is cancelled as `lineup.cancel` would: a waiting one is removed
    // at once, a running one is aborted and settles when its `run` returns.
    // The group settles once all of them have.
    cancel: () => {
      if (settled || cancelled) return false
      cancelled = true
      stopped = true
      for (const handle of [...live]) handle.cancel()
      settleIfDone()
      return true
    },
  }
}
