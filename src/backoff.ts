/**
 * `backoff`: the delay function retries use by default, with exponential
 * growth, a cap and full jitter.
 *
 * @module
 */

import type { BackoffOptions } from './types.js'
import { show } from './show.js'

// Long enough that a service having a moment gets one, short enough that a
// blip costs the caller little.
const DEFAULT_INITIAL_MS = 1000

// Doubling, the usual exponential step.
const DEFAULT_FACTOR = 2

// Half a minute: past this, waiting longer rarely helps and keeps a task, and
// its key, held up for little gain.
const DEFAULT_MAX_MS = 30_000

// Full jitter by default, so tasks that failed together don't all retry
// together.
const DEFAULT_JITTER = true

/**
 * Make a delay function for a retry policy's `delayMs`: exponential growth
 * from `initialMs` by `factor`, capped at `maxMs`, and by default with "full
 * jitter", a random delay between 0 and that value, as AWS's backoff
 * guidance describes. It is also the default `delayMs`, with its defaults.
 *
 * The delay for attempt `n` is `min(maxMs, initialMs * factor ** (n - 1))`,
 * times `Math.random()` with jitter. An attempt below 1 is treated as 1.
 * With the defaults, that is up to 1 s, 2 s, 4 s and so on, never more than
 * 30 s. With a `maxMs` above 2147483647 (about 24.8 days, the longest
 * `setTimeout` waits), or `Infinity`, the delay can grow past it, and a retry
 * refuses such a delay: the task fails with a `TypeError`.
 *
 * @param options - Optionally `initialMs`, `factor`, `maxMs` and `jitter`.
 * @returns A function from the number of the attempt that just failed,
 * counted from 1, to how long to wait before the next one, in milliseconds.
 * @throws TypeError naming the option and the value it got, if `initialMs`
 * is not a non-negative finite number, `factor` is not a finite number of at
 * least 1, `maxMs` is not a non-negative number or `Infinity`, or `jitter`
 * is not a boolean.
 * @category Retries
 *
 * @example
 * const lineup = createLineup({
 *   retry: { retries: 5, delayMs: backoff({ initialMs: 200, maxMs: 5_000 }) },
 * })
 *
 * @example
 * // Without jitter the delays are exact: 100, 300, 900, 1000, 1000, …
 * const delay = backoff({ initialMs: 100, factor: 3, maxMs: 1000, jitter: false })
 * delay(3) // 900
 */
export function backoff(options?: BackoffOptions): (attempt: number) => number {
  const { initialMs, factor, maxMs, jitter } = checkBackoffOptions(options)
  return (attempt) => {
    // NaN fails the comparison too, so it is also treated as 1.
    const n = attempt >= 1 ? attempt : 1
    // 0 times an exponent that has overflowed to Infinity would be NaN.
    if (initialMs === 0) return 0
    const capped = Math.min(maxMs, initialMs * factor ** (n - 1))
    // With no cap the growth can overflow to Infinity. A random share of it
    // would be Infinity, or NaN when the random number is 0, so Infinity is
    // returned unjittered.
    return jitter && Number.isFinite(capped) ? Math.random() * capped : capped
  }
}

function checkBackoffOptions(options: BackoffOptions | undefined): {
  readonly initialMs: number
  readonly factor: number
  readonly maxMs: number
  readonly jitter: boolean
} {
  // A caller without TypeScript can pass anything, so read every option as
  // possibly missing and check it.
  const {
    initialMs = DEFAULT_INITIAL_MS,
    factor = DEFAULT_FACTOR,
    maxMs = DEFAULT_MAX_MS,
    jitter = DEFAULT_JITTER,
  }: BackoffOptions = options ?? {}
  if (!(Number.isFinite(initialMs) && initialMs >= 0)) {
    throw new TypeError(
      `initialMs must be a non-negative finite number; got ${show(initialMs)}`
    )
  }
  if (!(Number.isFinite(factor) && factor >= 1)) {
    throw new TypeError(
      `factor must be a finite number of at least 1; got ${show(factor)}`
    )
  }
  if (!(typeof maxMs === 'number' && maxMs >= 0)) {
    throw new TypeError(
      `maxMs must be a non-negative number or Infinity; got ${show(maxMs)}`
    )
  }
  if (typeof jitter !== 'boolean') {
    throw new TypeError(`jitter must be a boolean; got ${show(jitter)}`)
  }
  return { initialMs, factor, maxMs, jitter }
}
