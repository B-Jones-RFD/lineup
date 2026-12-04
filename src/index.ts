/**
 * An in-process task queue that knows every task by id: a concurrency limit,
 * one running task per key, priorities, cancellation, look-up and status
 * events, and groups of tasks run in series or in parallel. For work that
 * must survive real conditions in one process: retries with backoff,
 * per-attempt timeouts, pause and resume, and a graceful close. Every export
 * is listed here; anything not re-exported is internal.
 *
 * @module
 */

export { backoff } from './backoff.js'
export { createLineup } from './lineup.js'
export type {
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
} from './types.js'
