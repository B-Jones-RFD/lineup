---
'@b-jones-rfd/lineup': minor
---

Reliability in one process: graceful close, retries with backoff, per-attempt timeouts, pause and resume, and priorities.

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
