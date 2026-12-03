import { describe, expectTypeOf, it } from 'vitest'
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
} from '../src/index.js'
import type * as T from '../src/types.js'

// Each exported type is imported by name above, so one missing from the
// package's export list fails the type check.
describe('exported types', () => {
  it('are the definitions in types.ts', () => {
    expectTypeOf<CancelResult>().toEqualTypeOf<T.CancelResult>()
    expectTypeOf<GroupHandle>().toEqualTypeOf<T.GroupHandle>()
    expectTypeOf<GroupOptions>().toEqualTypeOf<T.GroupOptions>()
    expectTypeOf<GroupOutcome>().toEqualTypeOf<T.GroupOutcome>()
    expectTypeOf<GroupTaskOutcome>().toEqualTypeOf<T.GroupTaskOutcome>()
    expectTypeOf<Lineup<number, string>>().toEqualTypeOf<
      T.Lineup<number, string>
    >()
    expectTypeOf<LineupEvent<number, string>>().toEqualTypeOf<
      T.LineupEvent<number, string>
    >()
    expectTypeOf<LineupListener<number, string>>().toEqualTypeOf<
      T.LineupListener<number, string>
    >()
    expectTypeOf<LineupOptions>().toEqualTypeOf<T.LineupOptions>()
    expectTypeOf<Outcome<number>>().toEqualTypeOf<T.Outcome<number>>()
    expectTypeOf<TaskContext<number>>().toEqualTypeOf<T.TaskContext<number>>()
    expectTypeOf<TaskHandle<number>>().toEqualTypeOf<T.TaskHandle<number>>()
    expectTypeOf<TaskSnapshot<number, string>>().toEqualTypeOf<
      T.TaskSnapshot<number, string>
    >()
    expectTypeOf<TaskSpec<number, string, boolean>>().toEqualTypeOf<
      T.TaskSpec<number, string, boolean>
    >()
    expectTypeOf<TaskStatus>().toEqualTypeOf<T.TaskStatus>()
  })
})
