/**
 * Usage examples. Not part of the published package. `pnpm lint` type-checks
 * them so they stay in step with the API, and each runs with
 * `node examples/<name>.ts` after `pnpm run build`. Import the package by name
 * (`@b-jones-rfd/lineup`), as a caller would.
 *
 * A graceful shutdown, as a deploy would trigger it. A lineup runs two tasks
 * at a time, retrying failures with `backoff()`. When SIGTERM arrives, the
 * handler closes the lineup: waiting tasks are cancelled, a task waiting to
 * retry settles with its last failure, and anything still running after the
 * deadline is aborted. The example sends SIGTERM to itself, so it runs start
 * to finish, and then exits on its own: a closed lineup leaves no timer
 * behind.
 */
import { backoff, createLineup } from '@b-jones-rfd/lineup'
import type { Outcome } from '@b-jones-rfd/lineup'

// How long running work gets to finish after SIGTERM. Kubernetes allows 30 s
// by default; this example is quicker.
const SHUTDOWN_GRACE_MS = 200

const lineup = createLineup({
  concurrency: 2,
  retry: {
    retries: 3,
    // Jitter is off so each run prints the same; leave it on in real use, so
    // tasks that fail together don't retry together.
    delayMs: backoff({ initialMs: 100, maxMs: 1000, jitter: false }),
  },
})

const started = Date.now()
const at = (): string => `${String(Date.now() - started).padStart(4)} ms`

lineup.subscribe((event) => {
  const { id, attempt } = event.task
  if (event.type === 'retrying') {
    const reason =
      event.error instanceof Error ? event.error.message : String(event.error)
    const inMs = event.retryAt - Date.now()
    console.log(`${at()} retrying ${id} in ${inMs} ms (${reason})`)
  } else if (event.type === 'started') {
    console.log(`${at()} started  ${id}, attempt ${attempt}`)
  } else if (event.type === 'settled') {
    console.log(`${at()} settled  ${id}: ${event.outcome.status}`)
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

// A long report that honours its signal, so the deadline can stop it.
const report = lineup.add({
  id: 'monthly-report',
  run: async ({ signal }) => {
    await wait(1000, signal)
    return 'report.pdf'
  },
})

// A sync whose service keeps refusing: it waits to retry when SIGTERM comes.
const sync = lineup.add({
  id: 'crm-sync',
  run: async ({ signal }) => {
    await wait(20, signal)
    throw new Error('CRM unavailable')
  },
})

// Short jobs that queue behind the two above.
const emails = ['welcome', 'invoice', 'reminder'].map((name) =>
  lineup.add({
    id: `email-${name}`,
    run: async ({ signal }) => wait(80, signal),
  })
)

process.once('SIGTERM', () => {
  console.log(`${at()} SIGTERM: closing`)
  void lineup
    .close({ cancelWaiting: true, abortAfterMs: SHUTDOWN_GRACE_MS })
    .then(() => console.log(`${at()} closed; nothing left to wait for`))
})

// Stands in for the deploy: the process signals itself.
setTimeout(() => process.kill(process.pid, 'SIGTERM'), 150)

const describe = (outcome: Outcome<unknown>): string =>
  outcome.status === 'cancelled'
    ? `cancelled (${outcome.started ? 'aborted' : 'never started'})`
    : outcome.status

const outcomes = await Promise.all(
  [report, sync, ...emails].map(
    async (handle) => `${handle.id}: ${describe(await handle.done)}`
  )
)
console.log(outcomes.join('\n'))
// The retry comes due at 120 ms but both slots are busy, so at SIGTERM it is
// still waiting and settles with its last failure. The deadline then stops
// the report:
//
// monthly-report: cancelled (aborted)
// crm-sync: failed
// email-welcome: succeeded
// email-invoice: succeeded
// email-reminder: cancelled (never started)
