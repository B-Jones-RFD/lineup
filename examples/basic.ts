/**
 * Usage examples. Not part of the published package. `pnpm lint` type-checks
 * them so they stay in step with the API, and each runs with
 * `node examples/<name>.ts` after `pnpm run build`. Import the package by name
 * (`@b-jones-rfd/lineup`), as a caller would.
 *
 * Three imports share a lineup that runs two at a time. Two are for the same
 * customer, so they never overlap; one is cancelled while it runs.
 */
import { createLineup } from '@b-jones-rfd/lineup'
import type { TaskContext } from '@b-jones-rfd/lineup'

type Meta = { readonly customer: string }

const lineup = createLineup<number, Meta>({ concurrency: 2 })

lineup.subscribe((event) => {
  const { id, meta } = event.task
  // These imports set no retry policy, so `retrying` never comes here; a
  // listener that switches on every type still handles it.
  const detail =
    event.type === 'progress'
      ? `${event.progress}%`
      : event.type === 'retrying'
        ? `in ${event.retryAt - Date.now()} ms`
        : event.type === 'settled'
          ? event.outcome.status
          : ''
  console.log(`${event.type.padEnd(8)} ${id} (${meta?.customer}) ${detail}`)
})

const wait = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => {
      clearTimeout(timer)
      reject(signal.reason)
    })
  })

// A stand-in for real work: four steps, reporting progress after each.
const importFor = (customer: string) => ({
  key: customer,
  meta: { customer },
  run: async ({ signal, report }: TaskContext<number>) => {
    for (let step = 1; step <= 4; step++) {
      await wait(50, signal)
      report(step * 25)
    }
    return 4
  },
})

const acme = lineup.add({ id: 'acme-1', ...importFor('acme') })
const acmeAgain = lineup.add({ id: 'acme-2', ...importFor('acme') })
const globex = lineup.add({ id: 'globex-1', ...importFor('globex') })

console.log(
  'waiting:',
  lineup.snapshot().map((task) => `${task.id} #${task.position}`)
)

setTimeout(() => console.log('cancel globex-1:', globex.cancel()), 120)

const outcomes = await Promise.all([acme.done, acmeAgain.done, globex.done])
console.log(outcomes.map((outcome) => outcome.status))
