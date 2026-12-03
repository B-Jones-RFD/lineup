/**
 * Usage examples. Not part of the published package. `pnpm lint` type-checks
 * them so they stay in step with the API, and each runs with
 * `node examples/<name>.ts` after `pnpm run build`. Import the package by name
 * (`@b-jones-rfd/lineup`), as a caller would.
 *
 * Two groups share a lineup that runs three tasks at a time, beside a report
 * that holds one slot throughout:
 *
 * - Onboarding runs three steps in series and stops at the first failure.
 *   The second step fails, so the third is skipped.
 * - Downloads run in parallel, two at a time, and are cancelled after 60 ms.
 *   The running download is aborted, the waiting one is removed, and the
 *   three the group never added are skipped.
 */
import { createLineup } from '@b-jones-rfd/lineup'
import type { GroupOutcome, TaskSpec } from '@b-jones-rfd/lineup'

const lineup = createLineup({ concurrency: 3 })

lineup.subscribe((event) => {
  const { id, groupId } = event.task
  const detail = event.type === 'settled' ? event.outcome.status : ''
  console.log(`${event.type.padEnd(8)} ${id} [${groupId ?? '-'}] ${detail}`)
})

const wait = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => {
      clearTimeout(timer)
      reject(signal.reason)
    })
  })

const report = lineup.add({
  id: 'nightly-report',
  run: async ({ signal }) => wait(150, signal),
})

const onboarding = lineup.group(
  { id: 'onboard-acme', mode: 'series', onFailure: 'stop' },
  [
    { run: async ({ signal }) => wait(100, signal) },
    {
      run: async ({ signal }) => {
        await wait(20, signal)
        throw new Error('The billing account was rejected')
      },
    },
    { run: () => console.log('Never runs: the group stopped') },
  ]
)

const download = (file: string): TaskSpec<unknown, undefined, string> => ({
  id: `download-${file}`,
  run: async ({ signal }) => {
    await wait(200, signal)
    return file
  },
})

const downloads = lineup.group(
  { id: 'downloads', mode: 'parallel', limit: 2 },
  ['a.csv', 'b.csv', 'c.csv', 'd.csv', 'e.csv'].map(download)
)

console.log(
  'lineup:',
  lineup.snapshot().map((task) => `${task.id} ${task.status}`)
)

setTimeout(() => console.log('cancel downloads:', downloads.cancel()), 60)

const show = (name: string, { status, outcomes }: GroupOutcome): void =>
  console.log(
    `${name}: ${status}`,
    outcomes.map((outcome) =>
      outcome.status === 'cancelled'
        ? `cancelled (${outcome.started ? 'aborted' : 'removed'})`
        : outcome.status
    )
  )

show('onboarding', await onboarding.done)
// onboarding: failed [ 'succeeded', 'failed', 'skipped' ]
show('downloads', await downloads.done)
// downloads: cancelled [ 'cancelled (aborted)', 'cancelled (removed)', 'skipped', 'skipped', 'skipped' ]
await report.done
