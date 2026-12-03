/**
 * An in-process task queue that knows every task by id: a concurrency limit,
 * one running task per key, cancellation, look-up and status events, and
 * groups of tasks run in series or in parallel. Every export is listed here;
 * anything not re-exported is internal.
 *
 * @module
 */

export { createLineup } from './lineup.js'
export type {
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
} from './types.js'
