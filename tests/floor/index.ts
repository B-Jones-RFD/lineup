/**
 * Type-checks the built package as a caller on the oldest supported TypeScript
 * would see it (pnpm run check:types-floor, after pnpm run build). Use every
 * export at least once, so each published declaration is checked.
 */
import { backoff, createLineup } from '@b-jones-rfd/lineup'
import type {
  BackoffOptions,
  CancelResult,
  CloseOptions,
  GroupHandle,
  GroupOptions,
  GroupOutcome,
  GroupTaskOutcome,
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
} from '@b-jones-rfd/lineup'

type Meta = { readonly label: string }

const backoffOptions: BackoffOptions = {
  initialMs: 100,
  factor: 2,
  maxMs: 1000,
  jitter: false,
}
const delay: (attempt: number) => number = backoff(backoffOptions)
const retry: RetryPolicy = {
  retries: 2,
  delayMs: delay,
  retryIf: (error: unknown, attempt: number) => attempt < 2 && error !== null,
}
const fixedDelay: RetryPolicy = { retries: 1, delayMs: 500 }

const options: LineupOptions = {
  concurrency: 2,
  retainSettled: 10,
  retry,
  timeoutMs: 5000,
}
const lineup: Lineup<number, Meta> = createLineup<number, Meta>(options)

const run = async (context: TaskContext<number>): Promise<string> => {
  context.report(context.attempt * 10)
  return context.signal.aborted ? 'stopped' : context.id
}
const spec: TaskSpec<number, Meta, string> = {
  id: 'a',
  key: 'k',
  meta: { label: 'first' },
  retry: fixedDelay,
  timeoutMs: 1000,
  priority: 5,
  run,
}
const handle: TaskHandle<string> = lineup.add(spec)
const done: Promise<Outcome<string>> = handle.done
const cancelled: CancelResult = handle.cancel()

const listener: LineupListener<number, Meta> = (
  event: LineupEvent<number, Meta>
) => {
  const status: TaskStatus = event.task.status
  if (event.type === 'retrying') {
    const error: unknown = event.error
    const retryAt: number = event.retryAt
    void [error, retryAt]
  }
  void status
}
const unsubscribe: () => void = lineup.subscribe(listener)
const found: TaskSnapshot<number, Meta> | undefined = lineup.get('a')
const attempt: number | undefined = found?.attempt
const retryAt: number | undefined = found?.retryAt
const priority: number | undefined = found?.priority
const all: TaskSnapshot<number, Meta>[] = lineup.snapshot()
const active: boolean = lineup.isActive('k')
const byId: CancelResult = lineup.cancel('a')

lineup.pause()
lineup.pause('k')
lineup.resume('k')
lineup.resume()
const paused: boolean = lineup.isPaused() || lineup.isPaused('k')

const groupOptions: GroupOptions = {
  id: 'nightly',
  mode: 'parallel',
  limit: 2,
  onFailure: 'stop',
}
const group: GroupHandle = lineup.group(groupOptions, [spec, { run }])
const groupDone: Promise<GroupOutcome> = group.done
const groupCancelled: boolean = group.cancel()
const skipped = (outcome: GroupTaskOutcome): boolean =>
  outcome.status === 'skipped'
const settledGroup: Promise<number> = groupDone.then(
  (outcome: GroupOutcome) => outcome.outcomes.filter(skipped).length
)

const idle: Promise<void> = lineup.onIdle()
const closeOptions: CloseOptions = { cancelWaiting: true, abortAfterMs: 1000 }
const closing: Promise<void> = lineup.close(closeOptions)
const closed: boolean = lineup.isClosed()

export const used = [
  done,
  cancelled,
  unsubscribe,
  attempt,
  retryAt,
  priority,
  all,
  active,
  byId,
  paused,
  groupCancelled,
  settledGroup,
  idle,
  closing,
  closed,
]
