# @b-jones-rfd/lineup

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
