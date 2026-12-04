[![CI](https://github.com/B-Jones-RFD/lineup/actions/workflows/main.yml/badge.svg?branch=main)](https://github.com/B-Jones-RFD/lineup/actions/workflows/main.yml)
[![npm version](https://img.shields.io/npm/v/%40b-jones-rfd%2Flineup?style=flat-square)](https://www.npmjs.com/package/@b-jones-rfd/lineup)
[![npm unpacked size](https://img.shields.io/npm/unpacked-size/%40b-jones-rfd%2Flineup?style=flat-square)](https://www.npmjs.com/package/@b-jones-rfd/lineup)
[![node](https://img.shields.io/node/v/%40b-jones-rfd%2Flineup?style=flat-square)](https://nodejs.org)
[![code style: prettier](https://img.shields.io/badge/code_style-prettier-ff69b4.svg?style=flat-square)](https://github.com/prettier/prettier)

# Lineup

An in-process task queue that knows every task by id. Add tasks and they run in order, a set number at a time; look any of them up while it waits, runs or shortly after it ends; cancel it by id whether it has started or not; keep two tasks for the same thing from running at once with a `key`; run a set of tasks one after another or a few at a time as a group; and listen to status events to show or save progress however you like. For work that has to survive real conditions in one process, tasks can retry with backoff, each attempt can time out, the lineup or one key can be paused, urgent tasks can go first, and `close` shuts down gracefully when the process is asked to stop. It is built for apps that show background work to people, such as an admin page for import jobs. The names follow [p-queue](https://github.com/sindresorhus/p-queue) where the idea is the same (`add`, `concurrency`, `onIdle`, `pause`, `priority`), retries follow [p-retry](https://github.com/sindresorhus/p-retry) (`retries` counts retries, not attempts), and cancellation and timeouts use `AbortSignal`, as `fetch` does. It differs from p-queue in three ways: a task's `done` resolves to an outcome and never rejects, tasks have ids and can be looked up and cancelled by id from anywhere, and `key` gives one-at-a-time exclusion. For describing effects for an Elm-style runtime, see [@b-jones-rfd/tea-set](https://www.npmjs.com/package/@b-jones-rfd/tea-set)'s `Task` and `Cmd`; for composing async work as a monad, see [@b-jones-rfd/func-help](https://www.npmjs.com/package/@b-jones-rfd/func-help)'s `AsyncIO`. Neither queues work, limits concurrency or tracks it by id.

## Requirements

- **Node.js 22.12 or later.** The package is ESM only; from 22.12, CommonJS projects can `require()` it too.
- **Browsers with Baseline Widely available features** (supported in Chrome, Edge, Firefox and Safari for at least 30 months).
- **TypeScript (optional):** any release from the last two years.
- Nothing else. There are no runtime dependencies.

## Installation

```sh
npm i @b-jones-rfd/lineup
# or
pnpm add @b-jones-rfd/lineup
# or
yarn add @b-jones-rfd/lineup
```

## Quick start

```ts
import { createLineup } from '@b-jones-rfd/lineup'

const lineup = createLineup({ concurrency: 2 })

lineup.subscribe((event) => console.log(event.type, event.task.id))

const handle = lineup.add({
  id: 'report-december',
  key: 'reports',
  run: async ({ signal }) => {
    const res = await fetch('https://example.com/reports/december', { signal })
    return res.status
  },
})

console.log(lineup.get('report-december')?.status) // 'queued'

const outcome = await handle.done
if (outcome.status === 'succeeded') console.log('HTTP', outcome.value)
else console.log(outcome.status)
```

More examples are in [`examples/`](https://github.com/B-Jones-RFD/lineup/tree/main/examples).

## Usage

A lineup holds tasks in three states: **waiting** in a queue, highest `priority` first and otherwise first in, first out; **running**; and **settled**. `createLineup` makes one; `add` puts a task in the queue and returns a handle at once. Tasks start in a microtask, never inside `add`, at most `concurrency` at a time.

Each task ends in an `Outcome`: `succeeded` with its value, `failed` with what its last attempt threw, or `cancelled` with its signal's reason and whether it had started. The handle's `done` resolves to the outcome and never rejects, so you need no `try`/`catch`, and a task nobody awaits can't cause an unhandled rejection.

The lineup lives in memory. Waiting and running tasks are lost when the process or page goes away; to keep a record, save what your listeners receive.

### Lineup

**Concurrency and keys.** `concurrency` (default `1`, or `Infinity`) limits running tasks across the lineup. Tasks with the same `key` never run at the same time; a waiting task whose key is busy is passed over, so the tasks behind it still start. `isActive(key)` tells you whether a task with that key is waiting or running.

```ts
const lineup = createLineup({ concurrency: 4 })
lineup.add({ key: 'customer-7', run: syncCustomer7 })
lineup.add({ key: 'customer-7', run: syncCustomer7Again }) // waits for the first
lineup.add({ key: 'customer-9', run: syncCustomer9 }) // starts alongside it
```

**Ids and look-up.** Give a task an `id`, or the lineup assigns `task-1`, `task-2`, and so on. `get(id)` returns a plain-data `TaskSnapshot` (status, place in the queue counted from 1, latest progress, meta, times) while the lineup holds the task; `snapshot()` lists the running tasks, then those waiting to retry, then the waiting ones. The last `retainSettled` settled tasks (default `100`) stay available to `get`, after which their ids can be used again. Adding a task whose id the lineup still holds throws.

**Cancellation.** `cancel(id)`, or the handle's `cancel()`, removes a waiting task (`'removed'`) or aborts a running task's `signal` (`'signalled'`). A running task should pass its signal on to `fetch` and the like; when it returns or throws after being aborted, it is `cancelled`, is not retried, and what it returned is dropped. A task waiting to retry is removed at once (`'removed'`) and settles as `cancelled` with `started: true`.

```ts
const handle = lineup.add({
  run: async ({ signal }) => (await fetch(url, { signal })).json(),
})
handle.cancel()
```

**Progress and events.** A task calls `report(progress)`; the latest value is on its snapshot and goes to listeners. `subscribe(listener)` sends `queued`, `started`, `progress` and `settled` events in that order for each task, with a `retrying` event and a fresh `started` for each retry, and returns a function that removes the listener. Subscribing the same function twice delivers each event to it once. A listener that throws doesn't affect the others or the lineup; its error is re-thrown in a microtask, as with `EventTarget`.

```ts
const lineup = createLineup<number, { file: string }>()
const stop = lineup.subscribe((event) => {
  if (event.type === 'progress') bar(event.task.meta?.file, event.progress)
  if (event.type === 'settled') save(event.task, event.outcome)
})
```

**Priority.** A task's `priority` (default `0`) decides its place in the queue: higher starts first, and equal priorities keep the order they were added, as in p-queue. Keys and pauses still apply, so a high-priority task whose key is busy is passed over. A task whose retry has come due starts ahead of every waiting task, whatever their priority, since it was admitted first.

```ts
lineup.add({ id: 'nightly-export', run: exportAll })
lineup.add({ id: 'password-reset', priority: 10, run: sendReset }) // goes first
```

**Timeouts.** `timeoutMs`, on a task or as a lineup default, bounds each attempt: a positive integer of milliseconds up to 2147483647 (about 24.8 days, the longest `setTimeout` waits), or `Infinity`, the default. An attempt still running then has its signal aborted with a `DOMException` named `TimeoutError` and fails with that error, as `fetch` does, so it is retried if the task's retry policy allows. Check `error.name === 'TimeoutError'` exactly as you would for `fetch`.

> **A timed-out attempt is abandoned, not awaited.** Its slot and key are freed at once, and whatever it does later (`report`, its result) is ignored. If `run` ignores its signal, it may still be holding an outside resource, such as a connection or a lock, when the next attempt, or another task with the same key, starts. Pass the signal on to everything `run` waits for.

**Pause and resume.** `pause()` stops waiting tasks from starting, and `pause(key)` stops only that key's tasks; running tasks carry on, and a paused task is passed over, so the tasks behind it still start. `resume()` and `resume(key)` undo each, and `isPaused()` and `isPaused(key)` each report one switch. A pause is a switch, not a count: pausing twice and resuming once resumes.

```ts
lineup.pause('customer-7') // their sync waits while their account is migrated
await migrate('customer-7')
lineup.resume('customer-7')
```

**Closing.** `close()` stops taking new work, as Node's `server.close()` does: afterwards `add` and `group` throw, while tasks already added still run, retries included, and a group created before `close` keeps adding its specs. It resolves once every task has settled. Two options make it go faster:

- `cancelWaiting: true` cancels every waiting task at once (`started: false`). A task waiting to retry settles with its last attempt's failure rather than as `cancelled`: nobody asked it to stop, it ran out of time, and that failure is what you would want to record. (A task you `cancel` yourself while it waits to retry is `cancelled`, because you did ask.)
- `abortAfterMs` is a deadline: a non-negative integer of milliseconds up to 2147483647. Tasks still running then have their signals aborted and settle as `cancelled` with `started: true`, and whatever still waits is ended as `cancelWaiting` would end it.

A group that either option stops skips the specs it never added, and settles as `failed`. Calling `close` again returns the same promise and can tighten an earlier call, never loosen it. `close` doesn't resume a paused lineup or key: tasks held back by a pause keep it from finishing until you `resume`, or pass `cancelWaiting` or a deadline. `onIdle()` resolves whenever nothing is waiting, running or waiting to retry, and no group has specs still to add, closed or not.

```ts
process.once('SIGTERM', () => {
  void lineup.close({ cancelWaiting: true, abortAfterMs: 20_000 })
})
```

**Groups.** `group(options, specs)` runs a set of tasks and settles them as one. With `mode: 'series'` each spec is added only after the one before it settles; with `mode: 'parallel'` specs are added while fewer than `limit` of them are waiting or running (default `Infinity`; `limit` is for parallel groups only). A group adds its tasks to the lineup when their turn comes, so `concurrency` and keys apply to them as to any task, and `limit` can only narrow them.

The group gets an `id`, or the next free `group-1`, `group-2`, …; a spec without an id of its own gets `<groupId>:<index>`, its 0-based place in `specs`, and every group task carries `groupId` on its snapshots and events. Every id is checked before anything is added: invalid options throw a `TypeError`, and an id already in use, or kept for another group's spec, throws an `Error`. A spec whose id something else takes later, before its turn comes, is `failed` with that `Error` instead of being added.

`onFailure` (default `'continue'`) decides what a failed task does: `'continue'` runs every spec, `'stop'` adds no more, and specs never added are `skipped`. The handle's `cancel()` removes the group's waiting tasks, aborts its running ones and skips the rest; `done` resolves once every task the group added has settled, and never rejects. The group is `cancelled` if its own `cancel()` was called, otherwise `succeeded` if every task succeeded and `failed` if not, with each spec's outcome in spec order.

```ts
const nightly = lineup.group({ mode: 'series', onFailure: 'stop' }, [
  { run: exportOrders },
  { run: ({ signal }) => uploadExport(signal) },
  { run: notifyFinance },
])
const { status, outcomes } = await nightly.done // outcomes: one per spec
```

### Retries

A task with a `retry` policy, or in a lineup with a default one, is tried again after a failed attempt. A retry is another attempt of the same task: same id, same handle, one `done` and one `settled` event. A group sees only each task's final outcome.

- `retries` counts retries, not attempts, as p-retry does: `retries: 2` means up to three attempts.
- `delayMs` is how long to wait before the next attempt: a number of milliseconds, or a function of the attempt that just failed and its error. It defaults to `backoff()`.
- `retryIf(error, attempt)` decides whether to retry this failure; by default every failure is retried.

A cancelled task is never retried, and neither is one whose lineup was closed with `cancelWaiting`. If `retryIf` or `delayMs` throws, or `delayMs` gives something that is not a delay (negative, `NaN`, or over 2147483647 ms), the task fails with that error, or a `TypeError` naming the value, so the mistake shows rather than being retried or hidden.

Between attempts the task's status stays `running`, its snapshot shows `retryAt`, and listeners receive `retrying` with the error and `retryAt`: enough for a UI to say "retrying in 30 seconds". While it waits, the task keeps its key, so no other task with that key starts, but it gives up its slot, so a long backoff doesn't block unrelated work. Its snapshot's `startedAt` stays the first attempt's, and `progress` keeps the last value reported.

`backoff(options)` makes a delay function: exponential growth from `initialMs` (default 1 s) by `factor` (default 2), capped at `maxMs` (default 30 s), and by default with full jitter, a random delay between 0 and that value, as in AWS's backoff guidance, so tasks that failed together don't retry together.

```ts
import { backoff, createLineup } from '@b-jones-rfd/lineup'

const lineup = createLineup({
  retry: {
    retries: 4,
    delayMs: backoff({ initialMs: 500, maxMs: 10_000 }),
    retryIf: (error) => !(error instanceof TypeError), // don't retry bugs
  },
})

lineup.subscribe((event) => {
  if (event.type === 'retrying') {
    showRetry(event.task.id, event.retryAt - Date.now())
  }
})
```

## API

Full generated reference:
**[b-jones-rfd.github.io/lineup](https://b-jones-rfd.github.io/lineup/)**.

### Lineup

| Export           | Kind     | Summary                                                                                                                                        |
| ---------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `createLineup`   | function | Create a lineup with a concurrency limit, a number of settled tasks to keep, and default retry policy and timeout                              |
| `Lineup`         | type     | The lineup: `add`, `cancel`, `get`, `snapshot`, `isActive`, `subscribe`, `group`, `close`, `isClosed`, `onIdle`, `pause`, `resume`, `isPaused` |
| `LineupOptions`  | type     | `concurrency`, `retainSettled`, `retry` and `timeoutMs`                                                                                        |
| `CloseOptions`   | type     | `cancelWaiting` and `abortAfterMs`                                                                                                             |
| `TaskSpec`       | type     | A task to add: `id`, `key`, `meta`, `retry`, `timeoutMs`, `priority` and `run`                                                                 |
| `TaskContext`    | type     | What `run` receives: `id`, `attempt`, `signal` and `report`                                                                                    |
| `TaskHandle`     | type     | What `add` returns: `id`, `done` and `cancel`                                                                                                  |
| `TaskStatus`     | type     | `queued`, `running`, `succeeded`, `failed` or `cancelled`                                                                                      |
| `TaskSnapshot`   | type     | A task's state at one moment, as plain data                                                                                                    |
| `Outcome`        | type     | How a task ended: `succeeded`, `failed` or `cancelled`                                                                                         |
| `CancelResult`   | type     | What a cancel did: `removed`, `signalled` or `unknown`                                                                                         |
| `LineupEvent`    | type     | `queued`, `started`, `progress`, `retrying` or `settled`                                                                                       |
| `LineupListener` | type     | A function that receives events                                                                                                                |

### Retries

| Export           | Kind     | Summary                                                              |
| ---------------- | -------- | -------------------------------------------------------------------- |
| `backoff`        | function | Make a delay function with exponential growth, a cap and full jitter |
| `RetryPolicy`    | type     | `retries`, `delayMs` and `retryIf`                                   |
| `BackoffOptions` | type     | `initialMs`, `factor`, `maxMs` and `jitter`                          |

### Groups

| Export             | Kind | Summary                                                                                    |
| ------------------ | ---- | ------------------------------------------------------------------------------------------ |
| `GroupOptions`     | type | `id`, `mode` (`series` or `parallel`), `limit` and `onFailure`                             |
| `GroupHandle`      | type | What `group` returns: `id`, `done` and `cancel`                                            |
| `GroupOutcome`     | type | How a group ended: `succeeded`, `failed` or `cancelled`, with each spec's outcome in order |
| `GroupTaskOutcome` | type | One spec's `Outcome`, or `skipped` if the group never added it                             |

## Contributing

This is a personal project maintained for my own work and is not accepting
contributions. Bug reports via
[issues](https://github.com/B-Jones-RFD/lineup/issues) are welcome;
security problems go through [private reporting](SECURITY.md).

If you want to build it locally:

```sh
pnpm install
pnpm dev        # vitest in watch mode
pnpm run ci     # lint, test (including type tests), build, package checks
pnpm run docs   # generate the API reference into docs/
```

The tests also run in Chromium and WebKit. Install those browsers once with
`pnpm exec playwright install chromium webkit`, then run
`pnpm run test:browser`.

## Versioning

[SemVer](https://semver.org/). A change to an exported type is treated as an API change. See the [CHANGELOG](CHANGELOG.md) for release notes and breaking changes.

## License

[MIT](LICENSE)
