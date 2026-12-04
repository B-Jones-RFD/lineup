/**
 * Usage examples. Not part of the published package. `pnpm lint` type-checks
 * them so they stay in step with the API, and each runs with
 * `node examples/<name>.ts` after `pnpm run build`. Import the package by name
 * (`@b-jones-rfd/lineup`), as a caller would.
 *
 * Three features on one lineup that runs a task at a time:
 *
 * - A timeout: the first attempt takes too long, fails with a `TimeoutError`
 *   as `fetch` would, and the retry that follows succeeds.
 * - Priority: an urgent task added last starts first.
 * - Pausing a key: one customer's work waits while another's runs.
 */
import { createLineup } from '@b-jones-rfd/lineup'

const lineup = createLineup({ concurrency: 1 })

lineup.subscribe((event) => {
  const { id, attempt } = event.task
  if (event.type === 'started') console.log(`started  ${id} (${attempt})`)
  if (event.type === 'retrying') {
    const name = event.error instanceof Error ? event.error.name : 'error'
    console.log(`retrying ${id} after a ${name}`)
  }
  if (event.type === 'settled') {
    console.log(`settled  ${id}: ${event.outcome.status}`)
  }
})

const wait = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => {
      clearTimeout(timer)
      reject(signal.reason)
    })
  })

console.log('-- a timeout, then a retry')
const rates = lineup.add({
  id: 'fetch-rates',
  timeoutMs: 100,
  retry: { retries: 1, delayMs: 50 },
  // The first attempt hangs past its timeout; the second is quick. Passing
  // the signal on lets the first stop as soon as it is abandoned.
  run: async ({ attempt, signal }) => {
    await wait(attempt === 1 ? 1000 : 20, signal)
    return { usd: 1, eur: 0.92 }
  },
})
console.log(await rates.done)
// started  fetch-rates (1)
// retrying fetch-rates after a TimeoutError
// started  fetch-rates (2)
// settled  fetch-rates: succeeded
// { status: 'succeeded', value: { usd: 1, eur: 0.92 } }

console.log('-- an urgent task goes first')
// Tasks added together all queue before the first starts, so priority
// decides the order. Equal priorities keep the order they were added.
const routine = ['routine-1', 'routine-2'].map((id) =>
  lineup.add({ id, run: async ({ signal }) => wait(10, signal) })
)
const urgent = lineup.add({
  id: 'urgent',
  priority: 10,
  run: async ({ signal }) => wait(10, signal),
})
console.log(
  'queue:',
  lineup.snapshot().map((task) => `${task.position}. ${task.id}`)
)
// queue: [ '1. urgent', '2. routine-1', '3. routine-2' ]
await Promise.all([urgent.done, ...routine.map((handle) => handle.done)])

console.log('-- pausing one key')
lineup.pause('acme')
const acme = lineup.add({
  id: 'acme-sync',
  key: 'acme',
  run: async ({ signal }) => wait(10, signal),
})
const globex = lineup.add({
  id: 'globex-sync',
  key: 'globex',
  run: async ({ signal }) => wait(10, signal),
})
await globex.done
console.log(
  `acme paused: ${lineup.isPaused('acme')}, acme-sync is ${lineup.get('acme-sync')?.status}`
)
// acme paused: true, acme-sync is queued
lineup.resume('acme')
await acme.done
