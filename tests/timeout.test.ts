import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createLineup } from '../src/index.js'
import { deferred, record, tick, untilAborted } from './test-utils.js'

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

const errorOf = (outcome: { status: string; error?: unknown }): unknown =>
  outcome.status === 'failed' ? outcome.error : undefined

describe('an attempt that runs too long', () => {
  it('has its signal aborted with a TimeoutError, and fails with that error', async () => {
    const lineup = createLineup()
    let signal: AbortSignal | undefined
    const handle = lineup.add({
      id: 't',
      timeoutMs: 100,
      run: (context) => {
        signal = context.signal
        return deferred().promise
      },
    })
    await tick()
    await tick(99)
    expect(lineup.get('t')?.status).toBe('running')
    expect(signal?.aborted).toBe(false)

    await tick(1)
    const outcome = await handle.done
    expect(outcome.status).toBe('failed')
    const error = errorOf(outcome)
    expect(error).toBeInstanceOf(DOMException)
    expect((error as DOMException).name).toBe('TimeoutError')
    expect((error as DOMException).message).toBe(
      'Attempt 1 of task "t" timed out after 100 ms'
    )
    expect(signal?.aborted).toBe(true)
    expect(signal?.reason).toBe(error)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('is retried if the policy allows, with retryIf given the TimeoutError and a fresh signal for the next attempt', async () => {
    const lineup = createLineup()
    const signals: AbortSignal[] = []
    const retryIf = vi.fn(() => true)
    const handle = lineup.add({
      timeoutMs: 100,
      retry: { retries: 1, delayMs: 10, retryIf },
      run: ({ attempt, signal }) => {
        signals.push(signal)
        return attempt === 1 ? deferred<string>().promise : 'second'
      },
    })
    await tick()
    await tick(100)
    await tick(10)
    expect(await handle.done).toEqual({ status: 'succeeded', value: 'second' })
    const [error, attempt] = retryIf.mock.calls[0] as unknown as [
      DOMException,
      number,
    ]
    expect(error.name).toBe('TimeoutError')
    expect(attempt).toBe(1)
    expect(signals.map((signal) => signal.aborted)).toEqual([true, false])
  })

  it('frees its slot and key at once', async () => {
    const lineup = createLineup()
    const hung = deferred<string>()
    const a = lineup.add({
      id: 'a',
      key: 'k',
      timeoutMs: 100,
      run: () => hung.promise,
    })
    const b = lineup.add({ id: 'b', key: 'k', run: () => 'b' })
    await tick()
    expect(lineup.get('b')?.status).toBe('queued')

    await tick(100)
    expect(await b.done).toEqual({ status: 'succeeded', value: 'b' })
    expect(lineup.isActive('k')).toBe(false)
    expect((await a.done).status).toBe('failed')
  })

  it('ignores the late reports and result of the abandoned attempt', async () => {
    const lineup = createLineup<number>()
    const { log } = record(lineup)
    const hung = deferred<string>()
    let report: ((progress: number) => void) | undefined
    const handle = lineup.add({
      id: 't',
      timeoutMs: 100,
      run: (context) => {
        report = context.report
        context.report(1)
        return hung.promise
      },
    })
    await tick()
    await tick(100)
    report?.(2)
    hung.resolve('late')
    await tick()

    expect((await handle.done).status).toBe('failed')
    expect(lineup.get('t')).toMatchObject({ status: 'failed', progress: 1 })
    expect(log).toEqual(['queued:t', 'started:t', 'progress:t:1', 'settled:t'])
  })

  it('does not let the abandoned attempt report into the next one', async () => {
    const lineup = createLineup<number>()
    const reports: ((progress: number) => void)[] = []
    const gate = deferred()
    lineup.add({
      id: 't',
      timeoutMs: 100,
      retry: { retries: 1, delayMs: 10 },
      run: ({ attempt, report }) => {
        reports.push(report)
        return attempt === 1 ? deferred().promise : gate.promise
      },
    })
    await tick()
    await tick(100)
    await tick(10)
    expect(lineup.get('t')?.attempt).toBe(2)
    reports[0]?.(50)
    expect(lineup.get('t')?.progress).toBeUndefined()
    reports[1]?.(60)
    expect(lineup.get('t')?.progress).toBe(60)
    gate.resolve()
  })
})

describe('timeouts and cancelling', () => {
  it('leaves a task the caller cancelled as cancelled, not timed out', async () => {
    const lineup = createLineup()
    const handle = lineup.add({ id: 't', timeoutMs: 1000, run: untilAborted })
    await tick()
    lineup.cancel('t')
    const outcome = await handle.done
    expect(outcome).toMatchObject({ status: 'cancelled', started: true })
    expect(
      outcome.status === 'cancelled' && (outcome.reason as Error).name
    ).toBe('AbortError')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('settles a cancelled attempt that ignores its signal as cancelled at its timeout', async () => {
    const lineup = createLineup()
    const handle = lineup.add({
      id: 't',
      timeoutMs: 1000,
      retry: { retries: 2, delayMs: 0 },
      run: () => deferred().promise,
    })
    await tick()
    lineup.cancel('t')
    await tick(1000)
    const outcome = await handle.done
    expect(outcome).toMatchObject({ status: 'cancelled', started: true })
    expect(
      outcome.status === 'cancelled' && (outcome.reason as Error).name
    ).toBe('AbortError')
    expect(lineup.get('t')?.attempt).toBe(1)
  })
})

describe('timers', () => {
  it('leaves no timer once an attempt finishes in time', async () => {
    const lineup = createLineup()
    await tick()
    const handle = lineup.add({ timeoutMs: 1000, run: () => 1 })
    await tick()
    expect(await handle.done).toEqual({ status: 'succeeded', value: 1 })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('starts no timer for an attempt without a timeout, or with Infinity', async () => {
    const lineup = createLineup({ concurrency: Infinity })
    lineup.add({ run: () => deferred().promise })
    lineup.add({ timeoutMs: Infinity, run: () => deferred().promise })
    await tick()
    expect(lineup.snapshot().every((task) => task.status === 'running')).toBe(
      true
    )
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('the lineup default', () => {
  it("applies to tasks without a timeout, and a spec's timeout overrides it", async () => {
    const lineup = createLineup({ concurrency: Infinity, timeoutMs: 100 })
    const byDefault = lineup.add({ id: 'a', run: () => deferred().promise })
    const none = lineup.add({
      id: 'b',
      timeoutMs: Infinity,
      run: () => deferred().promise,
    })
    const shorter = lineup.add({
      id: 'c',
      timeoutMs: 50,
      run: () => deferred().promise,
    })
    await tick()
    await tick(50)
    expect((await shorter.done).status).toBe('failed')
    expect(lineup.get('a')?.status).toBe('running')

    await tick(50)
    expect((await byDefault.done).status).toBe('failed')
    await tick(1000)
    expect(lineup.get('b')?.status).toBe('running')
    none.cancel()
  })
})

describe('invalid timeouts', () => {
  const values: unknown[] = [
    0,
    -1,
    1.5,
    NaN,
    -Infinity,
    2_147_483_648,
    '100',
    null,
  ]
  const message = (value: unknown) =>
    `timeoutMs must be a positive integer up to 2147483647, or Infinity; got ${
      typeof value === 'string' ? JSON.stringify(value) : String(value)
    }`

  it.each(values)('createLineup throws a TypeError for %s', (value) => {
    expect(() => createLineup({ timeoutMs: value as number })).toThrow(
      new TypeError(message(value))
    )
  })

  it.each(values)('add throws a TypeError for %s, adding nothing', (value) => {
    const lineup = createLineup()
    expect(() =>
      lineup.add({ id: 't', timeoutMs: value as number, run: () => 1 })
    ).toThrow(new TypeError(message(value)))
    expect(lineup.get('t')).toBeUndefined()
  })

  it('makes group check every spec before adding any', () => {
    const lineup = createLineup()
    expect(() =>
      lineup.group({ id: 'g', mode: 'parallel' }, [
        { run: () => 1 },
        { timeoutMs: 0, run: () => 2 },
      ])
    ).toThrow(new TypeError(message(0)))
    expect(lineup.get('g:0')).toBeUndefined()
  })
})

describe('the longest timeout a timer can wait', () => {
  it('accepts a timeoutMs of 2147483647', () => {
    expect(() => createLineup({ timeoutMs: 2_147_483_647 })).not.toThrow()
    expect(() =>
      createLineup().add({ timeoutMs: 2_147_483_647, run: () => 1 })
    ).not.toThrow()
  })
})
