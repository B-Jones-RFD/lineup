import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { backoff, createLineup } from '../src/index.js'
import type { RetryPolicy } from '../src/index.js'
import { deferred, record, tick, untilAborted } from './test-utils.js'

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** A `run` that throws a new error on each of its first `failures` calls, then returns its call count. */
const failing = (failures: number) => {
  const errors: Error[] = []
  let calls = 0
  const run = vi.fn((): number => {
    calls++
    if (calls <= failures) {
      const error = new Error(`attempt ${calls}`)
      errors.push(error)
      throw error
    }
    return calls
  })
  return { run, errors }
}

describe('attempts', () => {
  it('makes up to retries + 1 attempts, each sending started', async () => {
    const lineup = createLineup()
    const { log } = record(lineup)
    const { run, errors } = failing(Infinity)
    const handle = lineup.add({
      id: 't',
      retry: { retries: 2, delayMs: 100 },
      run,
    })
    await tick()
    await tick(100)
    await tick(100)
    expect(await handle.done).toEqual({ status: 'failed', error: errors[2] })
    expect(run).toHaveBeenCalledTimes(3)
    expect(log).toEqual([
      'queued:t',
      'started:t',
      'retrying:t',
      'started:t',
      'retrying:t',
      'started:t',
      'settled:t',
    ])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('stops once an attempt succeeds', async () => {
    const lineup = createLineup()
    const { run } = failing(1)
    const handle = lineup.add({ retry: { retries: 3, delayMs: 10 }, run })
    await tick()
    await tick(10)
    expect(await handle.done).toEqual({ status: 'succeeded', value: 2 })
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('counts attempts from 1 in the context and on the snapshot', async () => {
    const lineup = createLineup()
    const seen: [number, number | undefined][] = []
    const handle = lineup.add({
      id: 't',
      retry: { retries: 2, delayMs: 10 },
      run: ({ attempt }) => {
        seen.push([attempt, lineup.get('t')?.attempt])
        throw new Error('again')
      },
    })
    await tick()
    await tick(10)
    await tick(10)
    await handle.done
    expect(seen).toEqual([
      [1, 1],
      [2, 2],
      [3, 3],
    ])
    expect(lineup.get('t')?.attempt).toBe(3)
  })

  it("keeps the first attempt's start time and the last progress across attempts", async () => {
    const lineup = createLineup<number>()
    const handle = lineup.add({
      id: 't',
      retry: { retries: 1, delayMs: 50 },
      run: ({ attempt, report }) => {
        if (attempt === 1) {
          report(40)
          throw new Error('first')
        }
        return 'second'
      },
    })
    await tick()
    const startedAt = lineup.get('t')?.startedAt
    expect(startedAt).toBeTypeOf('number')

    await tick(50)
    expect(await handle.done).toEqual({ status: 'succeeded', value: 'second' })
    expect(lineup.get('t')).toMatchObject({ startedAt, progress: 40 })
  })

  it('ignores reports from an attempt that has failed', async () => {
    const lineup = createLineup<number>()
    const { log } = record(lineup)
    let first: ((progress: number) => void) | undefined
    const gate = deferred()
    lineup.add({
      id: 't',
      retry: { retries: 1, delayMs: 50 },
      run: ({ attempt, report }) => {
        if (attempt === 1) {
          first = report
          throw new Error('first')
        }
        return gate.promise
      },
    })
    await tick()
    first?.(10)
    await tick(50)
    first?.(20)
    expect(lineup.get('t')?.progress).toBeUndefined()
    expect(log.filter((line) => line.startsWith('progress'))).toEqual([])
    gate.resolve()
  })
})

describe('the wait between attempts', () => {
  it('sends retrying with the error and retryAt, which the snapshot shows', async () => {
    const lineup = createLineup()
    const { events } = record(lineup)
    const { run, errors } = failing(1)
    lineup.add({ id: 't', retry: { retries: 1, delayMs: 250 }, run })
    await tick()

    const retryAt = Date.now() + 250
    expect(events.at(-1)).toMatchObject({
      type: 'retrying',
      error: errors[0],
      retryAt,
      task: { id: 't', status: 'running', attempt: 1, retryAt },
    })
    expect(lineup.get('t')).toMatchObject({
      status: 'running',
      attempt: 1,
      retryAt,
    })

    await tick(250)
    expect(lineup.get('t')).toMatchObject({
      status: 'succeeded',
      attempt: 2,
      retryAt: undefined,
    })
  })

  it('starts the next attempt after delayMs, called with the failed attempt and its error', async () => {
    const lineup = createLineup()
    const { run, errors } = failing(2)
    const delayMs = vi.fn((attempt: number) => attempt * 100)
    const handle = lineup.add({ retry: { retries: 2, delayMs }, run })
    await tick()
    await tick(99)
    expect(run).toHaveBeenCalledTimes(1)
    await tick(1)
    expect(run).toHaveBeenCalledTimes(2)
    await tick(199)
    expect(run).toHaveBeenCalledTimes(2)
    await tick(1)
    expect(await handle.done).toEqual({ status: 'succeeded', value: 3 })
    expect(delayMs.mock.calls).toEqual([
      [1, errors[0]],
      [2, errors[1]],
    ])
  })

  it('takes the delay from backoff() with full jitter when delayMs is not given', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5)
    const lineup = createLineup()
    const { run } = failing(1)
    lineup.add({ id: 't', retry: { retries: 1 }, run })
    await tick()
    expect(lineup.get('t')?.retryAt).toBe(Date.now() + 500)
    await tick(499)
    expect(run).toHaveBeenCalledTimes(1)
    await tick(1)
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('accepts backoff() as delayMs', async () => {
    const lineup = createLineup()
    const { events } = record(lineup)
    const { run } = failing(2)
    const handle = lineup.add({
      retry: { retries: 2, delayMs: backoff({ initialMs: 10, jitter: false }) },
      run,
    })
    const retryAts: number[] = []
    lineup.subscribe((event) => {
      if (event.type === 'retrying') retryAts.push(event.retryAt - Date.now())
    })
    await tick()
    await tick(10)
    await tick(20)
    expect((await handle.done).status).toBe('succeeded')
    expect(retryAts).toEqual([10, 20])
    expect(events.filter((event) => event.type === 'retrying')).toHaveLength(2)
  })

  it('keeps the key of a task waiting to retry, but frees its slot', async () => {
    const lineup = createLineup({ concurrency: 1 })
    const { run } = failing(1)
    lineup.add({ id: 'a', key: 'k', retry: { retries: 1, delayMs: 1000 }, run })
    lineup.add({ id: 'b', key: 'k', run: () => 'b' })
    const other = deferred()
    lineup.add({ id: 'c', run: () => other.promise })
    await tick()

    expect(lineup.get('a')?.retryAt).toBeTypeOf('number')
    expect(lineup.get('c')?.status).toBe('running')
    expect(lineup.get('b')?.status).toBe('queued')
    expect(lineup.isActive('k')).toBe(true)

    other.resolve()
    await tick()
    expect(lineup.get('b')?.status).toBe('queued')

    await tick(1000)
    expect(lineup.get('a')?.status).toBe('succeeded')
    expect(lineup.get('b')?.status).toBe('succeeded')
  })

  it('starts a due retry before tasks that are waiting', async () => {
    const lineup = createLineup({ concurrency: 1 })
    const { log } = record(lineup)
    const { run } = failing(1)
    lineup.add({ id: 'a', retry: { retries: 1, delayMs: 100 }, run })
    const gate = deferred()
    lineup.add({ id: 'x', run: () => gate.promise })
    lineup.add({ id: 'y', run: () => 'y' })
    await tick()
    await tick(100)
    // a is due, but x holds the only slot.
    expect(lineup.get('a')?.status).toBe('running')
    expect(lineup.get('y')?.status).toBe('queued')

    gate.resolve()
    await tick()
    expect(log.filter((line) => line.startsWith('started'))).toEqual([
      'started:a',
      'started:x',
      'started:a',
      'started:y',
    ])
  })

  it('lists a task waiting to retry after running tasks and before waiting ones', async () => {
    const lineup = createLineup({ concurrency: 2 })
    const { run } = failing(1)
    const gate = deferred()
    lineup.add({ id: 'r', retry: { retries: 1, delayMs: 100 }, run })
    lineup.add({ id: 'g', run: () => gate.promise })
    lineup.add({ id: 'h', run: () => gate.promise })
    lineup.add({ id: 'w', run: () => undefined })
    await tick()
    expect(lineup.snapshot().map((task) => task.id)).toEqual([
      'g',
      'h',
      'r',
      'w',
    ])
    gate.resolve()
  })

  it('keeps onIdle pending until the retry has run', async () => {
    const lineup = createLineup()
    const { run } = failing(1)
    lineup.add({ retry: { retries: 1, delayMs: 100 }, run })
    await tick()
    const idle = vi.fn()
    void lineup.onIdle().then(idle)
    await tick(99)
    expect(idle).not.toHaveBeenCalled()
    await tick(1)
    expect(idle).toHaveBeenCalledOnce()
  })
})

describe('when not to retry', () => {
  it('settles as failed at once when retryIf returns false', async () => {
    const lineup = createLineup()
    const { log } = record(lineup)
    const { run, errors } = failing(1)
    const retryIf = vi.fn(() => false)
    const handle = lineup.add({
      id: 't',
      retry: { retries: 3, delayMs: 100, retryIf },
      run,
    })
    await tick()
    expect(await handle.done).toEqual({ status: 'failed', error: errors[0] })
    expect(retryIf).toHaveBeenCalledWith(errors[0], 1)
    expect(log).toEqual(['queued:t', 'started:t', 'settled:t'])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('retries only the failures retryIf accepts, given each attempt number', async () => {
    const lineup = createLineup()
    const { run, errors } = failing(Infinity)
    const retryIf = vi.fn((_error: unknown, attempt: number) => attempt < 2)
    const handle = lineup.add({
      retry: { retries: 5, delayMs: 10, retryIf },
      run,
    })
    await tick()
    await tick(10)
    expect(await handle.done).toEqual({ status: 'failed', error: errors[1] })
    expect(retryIf.mock.calls).toEqual([
      [errors[0], 1],
      [errors[1], 2],
    ])
  })

  it('never retries a task cancelled while it runs', async () => {
    const lineup = createLineup()
    const { log } = record(lineup)
    const run = vi.fn(untilAborted)
    const handle = lineup.add({
      id: 't',
      retry: { retries: 3, delayMs: 0 },
      run,
    })
    await tick()
    expect(lineup.cancel('t')).toBe('signalled')
    expect(await handle.done).toMatchObject({
      status: 'cancelled',
      started: true,
    })
    await tick(100)
    expect(run).toHaveBeenCalledOnce()
    expect(log).toEqual(['queued:t', 'started:t', 'settled:t'])
  })

  it('settles a task cancelled while it waits to retry at once, as cancelled after starting', async () => {
    const lineup = createLineup()
    const { run } = failing(Infinity)
    const handle = lineup.add({
      id: 't',
      key: 'k',
      retry: { retries: 3, delayMs: 1000 },
      run,
    })
    await tick()
    expect(handle.cancel()).toBe('removed')
    const outcome = await handle.done
    expect(outcome).toMatchObject({ status: 'cancelled', started: true })
    expect(
      outcome.status === 'cancelled' && (outcome.reason as Error).name
    ).toBe('AbortError')
    expect(lineup.get('t')).toMatchObject({
      status: 'cancelled',
      retryAt: undefined,
    })
    expect(lineup.isActive('k')).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
    await tick(1000)
    expect(run).toHaveBeenCalledOnce()
  })

  it('starts a task waiting for the key once a retrying task with that key is cancelled', async () => {
    const lineup = createLineup()
    const { run } = failing(Infinity)
    lineup.add({ id: 'a', key: 'k', retry: { retries: 3, delayMs: 1000 }, run })
    const b = lineup.add({ id: 'b', key: 'k', run: () => 'b' })
    await tick()
    expect(lineup.get('b')?.status).toBe('queued')
    lineup.cancel('a')
    expect(await b.done).toEqual({ status: 'succeeded', value: 'b' })
  })

  it('sends done and settled once, with the final outcome', async () => {
    const lineup = createLineup()
    const { events } = record(lineup)
    const { run } = failing(2)
    const handle = lineup.add({ retry: { retries: 2, delayMs: 10 }, run })
    const then = vi.fn()
    void handle.done.then(then)
    await tick()
    await tick(10)
    await tick(10)
    expect(then).toHaveBeenCalledOnce()
    expect(then).toHaveBeenCalledWith({ status: 'succeeded', value: 3 })
    expect(events.filter((event) => event.type === 'settled')).toHaveLength(1)
  })
})

describe('the lineup default', () => {
  it("applies to tasks without a policy, and a spec's policy overrides it", async () => {
    const lineup = createLineup({
      concurrency: Infinity,
      retry: { retries: 1, delayMs: 10 },
    })
    const byDefault = failing(Infinity)
    const none = failing(Infinity)
    const more = failing(Infinity)
    const handles = [
      lineup.add({ run: byDefault.run }),
      lineup.add({ retry: { retries: 0 }, run: none.run }),
      lineup.add({ retry: { retries: 2, delayMs: 10 }, run: more.run }),
    ]
    await tick()
    await tick(10)
    await tick(10)
    await Promise.all(handles.map((handle) => handle.done))
    expect(byDefault.run).toHaveBeenCalledTimes(2)
    expect(none.run).toHaveBeenCalledTimes(1)
    expect(more.run).toHaveBeenCalledTimes(3)
  })

  it('makes one attempt without a policy', async () => {
    const lineup = createLineup()
    const { run } = failing(Infinity)
    await tick()
    const handle = lineup.add({ run })
    await tick()
    expect((await handle.done).status).toBe('failed')
    expect(run).toHaveBeenCalledOnce()
  })
})

describe('caller code that goes wrong', () => {
  it('fails the task with what retryIf throws', async () => {
    const lineup = createLineup()
    const thrown = new Error('retryIf')
    const handle = lineup.add({
      retry: {
        retries: 1,
        delayMs: 10,
        retryIf: () => {
          throw thrown
        },
      },
      run: failing(Infinity).run,
    })
    await tick()
    expect(await handle.done).toEqual({ status: 'failed', error: thrown })
  })

  it('fails the task with what delayMs throws', async () => {
    const lineup = createLineup()
    const thrown = new Error('delayMs')
    const handle = lineup.add({
      retry: {
        retries: 1,
        delayMs: () => {
          throw thrown
        },
      },
      run: failing(Infinity).run,
    })
    await tick()
    expect(await handle.done).toEqual({ status: 'failed', error: thrown })
  })

  it.each([-1, NaN, Infinity, 2_147_483_648, '5', undefined])(
    'fails the task with a TypeError when delayMs returns %s',
    async (value) => {
      const lineup = createLineup()
      const { run } = failing(Infinity)
      const handle = lineup.add({
        retry: { retries: 1, delayMs: () => value as number },
        run,
      })
      await tick()
      const outcome = await handle.done
      expect(outcome.status === 'failed' && outcome.error).toEqual(
        new TypeError(
          `delayMs must return a non-negative number up to 2147483647; got ${
            typeof value === 'string' ? JSON.stringify(value) : String(value)
          }`
        )
      )
      expect(run).toHaveBeenCalledOnce()
    }
  )
})

describe('invalid policies', () => {
  const cases: [unknown, string][] = [
    [null, 'retry must be an object; got null'],
    [3, 'retry must be an object; got 3'],
    [{}, 'retries must be a non-negative integer; got undefined'],
    [{ retries: -1 }, 'retries must be a non-negative integer; got -1'],
    [{ retries: 1.5 }, 'retries must be a non-negative integer; got 1.5'],
    [
      { retries: Infinity },
      'retries must be a non-negative integer; got Infinity',
    ],
    [{ retries: '2' }, 'retries must be a non-negative integer; got "2"'],
    [
      { retries: 1, delayMs: -1 },
      'delayMs must be a non-negative number up to 2147483647, or a function; got -1',
    ],
    [
      { retries: 1, delayMs: NaN },
      'delayMs must be a non-negative number up to 2147483647, or a function; got NaN',
    ],
    [
      { retries: 1, delayMs: Infinity },
      'delayMs must be a non-negative number up to 2147483647, or a function; got Infinity',
    ],
    [
      { retries: 1, delayMs: '5' },
      'delayMs must be a non-negative number up to 2147483647, or a function; got "5"',
    ],
    [
      { retries: 1, delayMs: 2_147_483_648 },
      'delayMs must be a non-negative number up to 2147483647, or a function; got 2147483648',
    ],
    [{ retries: 1, retryIf: true }, 'retryIf must be a function; got true'],
  ]

  it.each(cases)('createLineup throws for %o', (retry, message) => {
    expect(() => createLineup({ retry: retry as RetryPolicy })).toThrow(
      new TypeError(message)
    )
  })

  it.each(cases)('add throws for %o, adding nothing', (retry, message) => {
    const lineup = createLineup()
    expect(() =>
      lineup.add({ id: 't', retry: retry as RetryPolicy, run: () => 1 })
    ).toThrow(new TypeError(message))
    expect(lineup.get('t')).toBeUndefined()
  })

  it('makes group check every spec before adding any', () => {
    const lineup = createLineup()
    expect(() =>
      lineup.group({ id: 'g', mode: 'parallel' }, [
        { run: () => 1 },
        { retry: { retries: -1 }, run: () => 2 },
      ])
    ).toThrow(new TypeError('retries must be a non-negative integer; got -1'))
    expect(lineup.get('g:0')).toBeUndefined()
  })

  it('accepts retries of 0, and delayMs of 0', () => {
    expect(() =>
      createLineup({ retry: { retries: 0, delayMs: 0 } })
    ).not.toThrow()
  })
})

describe('the longest delay a timer can wait', () => {
  it('accepts a delayMs of 2147483647', () => {
    expect(() =>
      createLineup({ retry: { retries: 1, delayMs: 2_147_483_647 } })
    ).not.toThrow()
  })

  it('fails the task, rather than retrying at once, when backoff grows past it', async () => {
    const lineup = createLineup()
    const { run } = failing(Infinity)
    const handle = lineup.add({
      retry: {
        retries: 5,
        delayMs: backoff({
          initialMs: 3_000_000_000,
          maxMs: Infinity,
          jitter: false,
        }),
      },
      run,
    })
    await tick()
    const outcome = await handle.done
    expect(outcome.status === 'failed' && outcome.error).toEqual(
      new TypeError(
        'delayMs must return a non-negative number up to 2147483647; got 3000000000'
      )
    )
    expect(run).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })
})
