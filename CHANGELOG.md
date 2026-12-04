# @b-jones-rfd/lineup

## 0.2.0

### Minor Changes

- 523f768: Reliability in one process: graceful close, retries with backoff, per-attempt timeouts, pause and resume, and priorities.

  - **`LineupEvent` gains a `retrying` variant** (`{ type: 'retrying', task, error, retryAt }`), sent between a failed attempt and the next. An exhaustive `switch` on `event.type`, such as one ending in `assertNever`, needs a `'retrying'` case to compile.
  - **New required members:** `TaskSnapshot` gains `attempt`, `retryAt` and `priority`; `TaskContext` gains `attempt`; `Lineup` gains the methods below. Code that only reads them is unaffected; code that builds these objects by hand, such as a test double, must add them.
  - **`close(options)`** stops taking new work (`add` and `group` then throw) and resolves once every task has settled. `cancelWaiting: true` cancels waiting tasks at once, and `abortAfterMs` aborts what is still running after a deadline. Calling it again can tighten an earlier call. `isClosed()` reports it.
  - **`onIdle()`** resolves when nothing is waiting, running or waiting to retry.
  - **Retries:** `retry: { retries, delayMs, retryIf }` on a task, or as a lineup default. A retry is another attempt of the same task, with the same id and handle and one `done`. `context.attempt` and the snapshot's `attempt` count from 1, and each attempt sends `started`. A task waiting to retry keeps its key but gives up its slot.
  - **`backoff(options)`** makes a delay function with exponential growth, a cap and full jitter. It is also the default `delayMs`: 1 s, doubling, capped at 30 s.
  - **Timeouts:** `timeoutMs` on a task, or as a lineup default, bounds each attempt. An attempt still running then has its signal aborted with a `DOMException` named `TimeoutError` and fails with that error, so it can be retried. The timed-out attempt is abandoned: its slot and key are freed at once.
  - **`pause(key?)`, `resume(key?)` and `isPaused(key?)`** hold back waiting tasks, for the whole lineup or one key, while running tasks carry on.
  - **`priority`** on a task: higher starts first, ties first in, first out. Keys and pauses still apply.
  - **Exported types:** `RetryPolicy`, `BackoffOptions` and `CloseOptions`.

## 0.1.0

### Minor Changes

- First release: an in-process task queue that tracks each task by id.

  - **`createLineup(options)`** creates a lineup that runs tasks first in, first out, at most `concurrency` at a time (default `1`), and keeps the last `retainSettled` settled tasks (default `100`) for look-up.
  - **`add(spec)`** queues a task and returns a handle whose `done` resolves to an `Outcome` (`succeeded`, `failed` or `cancelled`) and never rejects.
  - **Keys:** tasks with the same `key` never run at once; a waiting task whose key is busy is passed over. `isActive(key)` says whether one is waiting or running.
  - **Cancellation:** `cancel(id)` or the handle's `cancel()` removes a waiting task or aborts a running task's `AbortSignal`.
  - **Look-up:** `get(id)` and `snapshot()` return plain-data snapshots with status, place in the queue, latest progress, meta and times.
  - **Events:** `subscribe(listener)` sends `queued`, `started`, `progress` and `settled` events in order for each task.
  - **Groups:** `group(options, specs)` runs tasks in series or in parallel (with a `limit`), stops after a failure with `onFailure: 'stop'`, and can be cancelled as a whole.
  - **Exported types:** `Lineup`, `LineupOptions`, `TaskSpec`, `TaskContext`, `TaskHandle`, `TaskStatus`, `TaskSnapshot`, `Outcome`, `CancelResult`, `LineupEvent`, `LineupListener`, `GroupOptions`, `GroupHandle`, `GroupOutcome` and `GroupTaskOutcome`.
