import { describe, expectTypeOf, it } from 'vitest'
import { createLineup } from '../src/index.js'
import type {
  GroupHandle,
  GroupOutcome,
  GroupTaskOutcome,
  LineupEvent,
  Outcome,
  TaskSnapshot,
} from '../src/index.js'

type Meta = { readonly label: string }

describe('group', () => {
  const lineup = createLineup<number, Meta>()

  it('returns a GroupHandle whose done is a GroupOutcome', () => {
    const group = lineup.group({ mode: 'series' }, [])
    expectTypeOf(group).toEqualTypeOf<GroupHandle>()
    expectTypeOf(group.done).toEqualTypeOf<Promise<GroupOutcome>>()
    expectTypeOf(group.cancel).returns.toEqualTypeOf<boolean>()
  })

  it("checks specs against the lineup's progress and meta", () => {
    lineup.group({ mode: 'parallel', limit: 2 }, [
      {
        meta: { label: 'first' },
        run: ({ report }) => {
          expectTypeOf(report).toEqualTypeOf<(progress: number) => void>()
          // @ts-expect-error progress is a number
          report('half')
        },
      },
      { run: async () => 'any value' },
    ])
    lineup.group({ mode: 'series' }, [
      // @ts-expect-error label must be a string
      { meta: { label: 1 }, run: () => undefined },
    ])
  })

  it('accepts only the documented modes and failure policies', () => {
    lineup.group({ mode: 'series', onFailure: 'stop' }, [])
    lineup.group({ mode: 'parallel', onFailure: 'continue' }, [])
    // @ts-expect-error 'serial' is not a mode
    lineup.group({ mode: 'serial' }, [])
    // @ts-expect-error 'abort' is not a failure policy
    lineup.group({ mode: 'series', onFailure: 'abort' }, [])
  })
})

describe('group outcomes', () => {
  it('has exactly three group statuses', () => {
    expectTypeOf<GroupOutcome['status']>().toEqualTypeOf<
      'succeeded' | 'failed' | 'cancelled'
    >()
    expectTypeOf<GroupOutcome['outcomes']>().toEqualTypeOf<
      readonly GroupTaskOutcome[]
    >()
  })

  it('narrows a task outcome on its status, including skipped', () => {
    const describeOutcome = (outcome: GroupTaskOutcome): string => {
      switch (outcome.status) {
        case 'skipped':
          expectTypeOf(outcome).toEqualTypeOf<{ readonly status: 'skipped' }>()
          return 'skipped'
        case 'succeeded':
          expectTypeOf(outcome.value).toEqualTypeOf<unknown>()
          return 'succeeded'
        case 'failed':
          expectTypeOf(outcome.error).toEqualTypeOf<unknown>()
          return 'failed'
        case 'cancelled':
          expectTypeOf(outcome.started).toEqualTypeOf<boolean>()
          return 'cancelled'
      }
    }
    expectTypeOf(describeOutcome).returns.toEqualTypeOf<string>()
    expectTypeOf<Outcome<unknown>>().toExtend<GroupTaskOutcome>()
  })
})

describe('groupId on snapshots and events', () => {
  it('is an optional string on snapshots and on the task an event carries', () => {
    expectTypeOf<TaskSnapshot<number, Meta>['groupId']>().toEqualTypeOf<
      string | undefined
    >()
    expectTypeOf<LineupEvent<number, Meta>['task']['groupId']>().toEqualTypeOf<
      string | undefined
    >()
  })
})
