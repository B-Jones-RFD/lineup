/**
 * Type-checks the built package as a caller on the oldest supported TypeScript
 * would see it (pnpm run check:types-floor, after pnpm run build). Use every
 * export at least once, so each published declaration is checked.
 */
import { createLineup } from '@b-jones-rfd/lineup'
import type {
  CancelResult,
  GroupHandle,
  GroupOptions,
  GroupOutcome,
  GroupTaskOutcome,
  Lineup,
  LineupEvent,
  LineupListener,
  LineupOptions,
  Outcome,
  TaskContext,
  TaskHandle,
  TaskSnapshot,
  TaskSpec,
  TaskStatus,
} from '@b-jones-rfd/lineup'

type Meta = { readonly label: string }

const options: LineupOptions = { concurrency: 2, retainSettled: 10 }
const lineup: Lineup<number, Meta> = createLineup<number, Meta>(options)

const run = async (context: TaskContext<number>): Promise<string> => {
  context.report(50)
  return context.signal.aborted ? 'stopped' : context.id
}
const spec: TaskSpec<number, Meta, string> = {
  id: 'a',
  key: 'k',
  meta: { label: 'first' },
  run,
}
const handle: TaskHandle<string> = lineup.add(spec)
const done: Promise<Outcome<string>> = handle.done
const cancelled: CancelResult = handle.cancel()

const listener: LineupListener<number, Meta> = (
  event: LineupEvent<number, Meta>
) => {
  const status: TaskStatus = event.task.status
  void status
}
const unsubscribe: () => void = lineup.subscribe(listener)
const found: TaskSnapshot<number, Meta> | undefined = lineup.get('a')
const all: TaskSnapshot<number, Meta>[] = lineup.snapshot()
const active: boolean = lineup.isActive('k')
const byId: CancelResult = lineup.cancel('a')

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

export const used = [
  done,
  cancelled,
  unsubscribe,
  found,
  all,
  active,
  byId,
  groupCancelled,
  settledGroup,
]
