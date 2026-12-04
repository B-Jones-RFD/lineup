import { describe, expectTypeOf, it } from 'vitest'
import { createLineup } from '../src/index.js'
import type {
  CancelResult,
  CloseOptions,
  Lineup,
  LineupEvent,
  LineupOptions,
  Outcome,
  RetryPolicy,
  TaskHandle,
  TaskSnapshot,
  TaskSpec,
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

  it('types the attempt, retry time and priority on snapshots', () => {
    expectTypeOf<TaskSnapshot<number, Meta>['attempt']>().toEqualTypeOf<
      number | undefined
    >()
    expectTypeOf<TaskSnapshot<number, Meta>['retryAt']>().toEqualTypeOf<
      number | undefined
    >()
    expectTypeOf<
      TaskSnapshot<number, Meta>['priority']
    >().toEqualTypeOf<number>()
  })

  it('narrows a retrying event to its error and retry time', () => {
    lineup.subscribe((event) => {
      if (event.type === 'retrying') {
        expectTypeOf(event.task).toEqualTypeOf<TaskSnapshot<number, Meta>>()
        expectTypeOf(event.error).toEqualTypeOf<unknown>()
        expectTypeOf(event.retryAt).toEqualTypeOf<number>()
      }
    })
  })
})

describe('retry, timeout and priority options', () => {
  it('gives a task its attempt number', () => {
    createLineup().add({
      run: ({ attempt }) => {
        expectTypeOf(attempt).toEqualTypeOf<number>()
      },
    })
  })

  it('types the options on a spec', () => {
    type Spec = TaskSpec<number, Meta, string>
    expectTypeOf<Spec['retry']>().toEqualTypeOf<RetryPolicy | undefined>()
    expectTypeOf<Spec['timeoutMs']>().toEqualTypeOf<number | undefined>()
    expectTypeOf<Spec['priority']>().toEqualTypeOf<number | undefined>()
  })

  it('types the defaults on the lineup options', () => {
    expectTypeOf<LineupOptions['retry']>().toEqualTypeOf<
      RetryPolicy | undefined
    >()
    expectTypeOf<LineupOptions['timeoutMs']>().toEqualTypeOf<
      number | undefined
    >()
  })
})

describe('RetryPolicy', () => {
  it('takes delayMs as a number or a function of the attempt and its error', () => {
    expectTypeOf<RetryPolicy['delayMs']>().toEqualTypeOf<
      number | ((attempt: number, error: unknown) => number) | undefined
    >()
    const fixed: RetryPolicy = { retries: 1, delayMs: 250 }
    const computed: RetryPolicy = {
      retries: 1,
      delayMs: (attempt, error) => {
        expectTypeOf(attempt).toEqualTypeOf<number>()
        expectTypeOf(error).toEqualTypeOf<unknown>()
        return attempt * 100
      },
    }
    void [fixed, computed]
  })

  it('gives retryIf the error and the attempt', () => {
    expectTypeOf<RetryPolicy['retryIf']>().toEqualTypeOf<
      ((error: unknown, attempt: number) => boolean) | undefined
    >()
    const policy: RetryPolicy = {
      retries: 1,
      retryIf: (error, attempt) => {
        expectTypeOf(error).toEqualTypeOf<unknown>()
        expectTypeOf(attempt).toEqualTypeOf<number>()
        return attempt < 3
      },
    }
    void policy
  })

  it('requires retries', () => {
    expectTypeOf<RetryPolicy['retries']>().toEqualTypeOf<number>()
    // @ts-expect-error retries is required
    const policy: RetryPolicy = { delayMs: 10 }
    void policy
  })
})

describe('closing, pausing and waiting', () => {
  const lineup = createLineup<number, Meta>()

  it('takes optional CloseOptions in close, which returns Promise<void>', () => {
    expectTypeOf(lineup.close).toEqualTypeOf<
      (options?: CloseOptions) => Promise<void>
    >()
    expectTypeOf<CloseOptions>().toEqualTypeOf<{
      readonly cancelWaiting?: boolean
      readonly abortAfterMs?: number
    }>()
  })

  it('types onIdle, isClosed, pause, resume and isPaused', () => {
    expectTypeOf(lineup.onIdle).toEqualTypeOf<() => Promise<void>>()
    expectTypeOf(lineup.isClosed).toEqualTypeOf<() => boolean>()
    expectTypeOf(lineup.pause).toEqualTypeOf<(key?: string) => void>()
    expectTypeOf(lineup.resume).toEqualTypeOf<(key?: string) => void>()
    expectTypeOf(lineup.isPaused).toEqualTypeOf<(key?: string) => boolean>()
  })
})

describe('an exhaustive switch on event.type', () => {
  it("fails to compile without a 'retrying' case, and compiles with one", () => {
    const withoutRetrying = (event: LineupEvent<number, Meta>): string => {
      switch (event.type) {
        case 'queued':
        case 'started':
        case 'progress':
        case 'settled':
          return event.type
        default: {
          // @ts-expect-error a retrying event is left unhandled
          const unhandled: never = event
          return unhandled
        }
      }
    }
    const withRetrying = (event: LineupEvent<number, Meta>): string => {
      switch (event.type) {
        case 'queued':
        case 'started':
        case 'progress':
        case 'retrying':
        case 'settled':
          return event.type
        default: {
          const unhandled: never = event
          return unhandled
        }
      }
    }
    expectTypeOf(withoutRetrying).toEqualTypeOf(withRetrying)
  })
})
