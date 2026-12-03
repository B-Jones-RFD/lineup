import { describe, expectTypeOf, it } from 'vitest'
import { createLineup } from '../src/index.js'
import type {
  CancelResult,
  Lineup,
  LineupEvent,
  Outcome,
  TaskHandle,
  TaskSnapshot,
} from '../src/index.js'

type Meta = { readonly label: string }

describe('createLineup', () => {
  it('defaults progress to unknown and meta to undefined', () => {
    expectTypeOf(createLineup()).toEqualTypeOf<Lineup<unknown, undefined>>()
  })

  it('carries progress and meta from its type arguments', () => {
    expectTypeOf(createLineup<number, Meta>()).toEqualTypeOf<
      Lineup<number, Meta>
    >()
  })
})

describe('add', () => {
  const lineup = createLineup<number, Meta>()

  it("infers done's outcome from what run returns", () => {
    expectTypeOf(lineup.add({ run: async () => 42 })).toEqualTypeOf<
      TaskHandle<number>
    >()
    expectTypeOf(lineup.add({ run: () => 'sync' }).done).toEqualTypeOf<
      Promise<Outcome<string>>
    >()
  })

  it('types report with the progress type', () => {
    lineup.add({
      run: ({ report, signal, id }) => {
        expectTypeOf(report).toEqualTypeOf<(progress: number) => void>()
        expectTypeOf(signal).toEqualTypeOf<AbortSignal>()
        expectTypeOf(id).toEqualTypeOf<string>()
        // @ts-expect-error progress is a number
        report('half')
      },
    })
  })

  it('types meta with the meta type', () => {
    lineup.add({ meta: { label: 'x' }, run: () => undefined })
    // @ts-expect-error label must be a string
    lineup.add({ meta: { label: 1 }, run: () => undefined })
  })

  it('narrows an outcome on its status', async () => {
    const outcome = await lineup.add({ run: () => 1 }).done
    if (outcome.status === 'succeeded')
      expectTypeOf(outcome.value).toEqualTypeOf<number>()
    if (outcome.status === 'failed')
      expectTypeOf(outcome.error).toEqualTypeOf<unknown>()
    if (outcome.status === 'cancelled')
      expectTypeOf(outcome.started).toEqualTypeOf<boolean>()
  })

  it('returns a CancelResult from cancel', () => {
    expectTypeOf(
      lineup.add({ run: () => 1 }).cancel()
    ).toEqualTypeOf<CancelResult>()
    expectTypeOf(lineup.cancel('id')).toEqualTypeOf<CancelResult>()
  })
})

describe('snapshots and events', () => {
  const lineup = createLineup<number, Meta>()

  it('carries progress and meta into snapshots', () => {
    expectTypeOf(lineup.get('id')).toEqualTypeOf<
      TaskSnapshot<number, Meta> | undefined
    >()
    expectTypeOf(lineup.snapshot()).toEqualTypeOf<
      TaskSnapshot<number, Meta>[]
    >()
    expectTypeOf<TaskSnapshot<number, Meta>['progress']>().toEqualTypeOf<
      number | undefined
    >()
    expectTypeOf<TaskSnapshot<number, Meta>['meta']>().toEqualTypeOf<
      Meta | undefined
    >()
  })

  it('carries progress and meta into events, narrowed on type', () => {
    lineup.subscribe((event) => {
      expectTypeOf(event).toEqualTypeOf<LineupEvent<number, Meta>>()
      if (event.type === 'progress')
        expectTypeOf(event.progress).toEqualTypeOf<number>()
      if (event.type === 'settled')
        expectTypeOf(event.outcome).toEqualTypeOf<Outcome<unknown>>()
    })
  })
})
