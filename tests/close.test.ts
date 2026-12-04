import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createLineup } from '../src/index.js'
import type { CloseOptions } from '../src/index.js'
import { deferred, record, tick, untilAborted } from './test-utils.js'

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('close', () => {
  it('refuses add and group once closed, and reports that it is closed', () => {
    const lineup = createLineup()
    expect(lineup.isClosed()).toBe(false)
    void lineup.close()
    expect(lineup.isClosed()).toBe(true)
    expect(() => lineup.add({ run: () => undefined })).toThrow(
      new Error('The lineup is closed')
    )
    expect(() =>
      lineup.group({ mode: 'series' }, [{ run: () => undefined }])
    ).toThrow(new Error('The lineup is closed'))
  })

  it('lets waiting tasks run, and resolves only once every task has settled', async () => {
    const lineup = createLineup()
    const gate = deferred()
    lineup.add({ id: 'a', run: () => gate.promise })
    lineup.add({ id: 'b', run: () => 'b' })
    await tick()

    const closed = vi.fn()
    void lineup.close().then(closed)
    await tick()
    expect(closed).not.toHaveBeenCalled()
    expect(lineup.get('a')?.status).toBe('running')
    expect(lineup.get('b')?.status).toBe('queued')

    gate.resolve()
    await tick()
    expect(lineup.get('a')?.status).toBe('succeeded')
    expect(lineup.get('b')?.status).toBe('succeeded')
    expect(closed).toHaveBeenCalledOnce()
  })

  it('resolves at once when nothing is waiting or running', async () => {
    const lineup = createLineup()
    const closed = vi.fn()
    void lineup.close().then(closed)
    await tick()
    expect(closed).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('cancels waiting tasks at once with cancelWaiting, and lets running ones finish', async () => {
    const lineup = createLineup()
    const { log } = record(lineup)
    const gate = deferred()
    const running = lineup.add({ id: 'a', run: () => gate.promise })
    const waiting = lineup.add({ id: 'b', run: () => 'b' })
    await tick()

    const closing = lineup.close({ cancelWaiting: true })
    expect(lineup.get('b')?.status).toBe('cancelled')
    expect(await waiting.done).toMatchObject({
      status: 'cancelled',
      started: false,
    })
    expect(lineup.get('a')?.status).toBe('running')

    gate.resolve()
    await closing
    expect(await running.done).toEqual({
      status: 'succeeded',
      value: undefined,
    })
    expect(log).toEqual([
      'queued:a',
      'queued:b',
      'started:a',
      'settled:b',
      'settled:a',
    ])
  })

  it('aborts running tasks at the deadline, which settle as cancelled after starting', async () => {
    const lineup = createLineup()
    const running = lineup.add({ id: 'a', run: untilAborted })
    const waiting = lineup.add({ id: 'b', run: () => 'b' })
    await tick()

    const closed = vi.fn()
    void lineup.close({ abortAfterMs: 1000 }).then(closed)
    await tick(999)
    expect(lineup.get('a')?.status).toBe('running')
    expect(lineup.get('b')?.status).toBe('queued')

    await tick(1)
    const outcome = await running.done
    expect(outcome).toMatchObject({ status: 'cancelled', started: true })
    expect(
      outcome.status === 'cancelled' && (outcome.reason as Error).name
    ).toBe('AbortError')
    expect(await waiting.done).toMatchObject({
      status: 'cancelled',
      started: false,
    })
    expect(closed).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('waits past the deadline for a running task that ignores its signal', async () => {
    const lineup = createLineup()
    const gate = deferred()
    const handle = lineup.add({ id: 'a', run: () => gate.promise })
    await tick()

    const closed = vi.fn()
    void lineup.close({ abortAfterMs: 100 }).then(closed)
    await tick(500)
    expect(lineup.get('a')?.status).toBe('running')
    expect(closed).not.toHaveBeenCalled()

    gate.resolve()
    await tick()
    expect(await handle.done).toMatchObject({
      status: 'cancelled',
      started: true,
    })
    expect(closed).toHaveBeenCalledOnce()
  })

  it('clears the deadline when everything settles first', async () => {
    const lineup = createLineup()
    const gate = deferred()
    let signal: AbortSignal | undefined
    lineup.add({
      run: (context) => {
        signal = context.signal
        return gate.promise
      },
    })
    await tick()

    const closing = lineup.close({ abortAfterMs: 1000 })
    expect(vi.getTimerCount()).toBe(1)
    gate.resolve()
    await closing
    expect(vi.getTimerCount()).toBe(0)
    await tick(1000)
    expect(signal?.aborted).toBe(false)
  })

  it('starts no deadline when there is nothing left to wait for', async () => {
    const lineup = createLineup()
    await lineup.close({ abortAfterMs: 1000 })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('returns the same promise from a second call, which tightens the first', async () => {
    const lineup = createLineup()
    const running = lineup.add({ id: 'a', run: untilAborted })
    const waiting = lineup.add({ id: 'b', run: () => 'b' })
    await tick()

    const first = lineup.close()
    expect(lineup.get('b')?.status).toBe('queued')
    const second = lineup.close({ cancelWaiting: true, abortAfterMs: 500 })
    expect(second).toBe(first)
    expect(await waiting.done).toMatchObject({
      status: 'cancelled',
      started: false,
    })

    await tick(500)
    expect(await running.done).toMatchObject({
      status: 'cancelled',
      started: true,
    })
    await first
  })

  it('keeps the earlier deadline when a later call asks for a later one', async () => {
    const lineup = createLineup()
    const handle = lineup.add({ run: untilAborted })
    await tick()

    void lineup.close({ abortAfterMs: 100 })
    void lineup.close({ abortAfterMs: 1000 })
    expect(vi.getTimerCount()).toBe(1)
    await tick(100)
    expect(await handle.done).toMatchObject({
      status: 'cancelled',
      started: true,
    })
  })

  it('brings the deadline forward when a later call asks for an earlier one', async () => {
    const lineup = createLineup()
    const handle = lineup.add({ id: 'a', run: untilAborted })
    await tick()

    void lineup.close({ abortAfterMs: 1000 })
    await tick(100)
    void lineup.close({ abortAfterMs: 100 })
    expect(vi.getTimerCount()).toBe(1)
    await tick(100)
    expect(await handle.done).toMatchObject({
      status: 'cancelled',
      started: true,
    })
  })

  it.each([
    [{ cancelWaiting: 'yes' }, 'cancelWaiting must be a boolean; got "yes"'],
    [{ cancelWaiting: 1 }, 'cancelWaiting must be a boolean; got 1'],
    [{ cancelWaiting: null }, 'cancelWaiting must be a boolean; got null'],
    [
      { abortAfterMs: -1 },
      'abortAfterMs must be a non-negative integer up to 2147483647, or Infinity; got -1',
    ],
    [
      { abortAfterMs: 1.5 },
      'abortAfterMs must be a non-negative integer up to 2147483647, or Infinity; got 1.5',
    ],
    [
      { abortAfterMs: NaN },
      'abortAfterMs must be a non-negative integer up to 2147483647, or Infinity; got NaN',
    ],
    [
      { abortAfterMs: -Infinity },
      'abortAfterMs must be a non-negative integer up to 2147483647, or Infinity; got -Infinity',
    ],
    [
      { abortAfterMs: '10' },
      'abortAfterMs must be a non-negative integer up to 2147483647, or Infinity; got "10"',
    ],
    [
      { abortAfterMs: null },
      'abortAfterMs must be a non-negative integer up to 2147483647, or Infinity; got null',
    ],
    [
      { abortAfterMs: 2_147_483_648 },
      'abortAfterMs must be a non-negative integer up to 2147483647, or Infinity; got 2147483648',
    ],
  ])(
    'throws a TypeError for %o, leaving the lineup open',
    (options, message) => {
      const lineup = createLineup()
      expect(() => lineup.close(options as unknown as CloseOptions)).toThrow(
        new TypeError(message)
      )
      expect(lineup.isClosed()).toBe(false)
    }
  )

  it('accepts a deadline of 0, which aborts on the next timer turn', async () => {
    const lineup = createLineup()
    const handle = lineup.add({ run: untilAborted })
    await tick()
    void lineup.close({ abortAfterMs: 0 })
    await tick()
    expect(await handle.done).toMatchObject({
      status: 'cancelled',
      started: true,
    })
  })
})

describe('onIdle', () => {
  it('resolves at once when the lineup is idle', async () => {
    const lineup = createLineup()
    const idle = vi.fn()
    void lineup.onIdle().then(idle)
    await tick()
    expect(idle).toHaveBeenCalledOnce()
  })

  it('resolves once the last task has settled', async () => {
    const lineup = createLineup({ concurrency: 2 })
    const gates = [deferred(), deferred()]
    for (const gate of gates) lineup.add({ run: () => gate.promise })
    await tick()

    const idle = vi.fn()
    void lineup.onIdle().then(idle)
    gates[0]?.resolve()
    await tick()
    expect(idle).not.toHaveBeenCalled()

    gates[1]?.resolve()
    await tick()
    expect(idle).toHaveBeenCalledOnce()
  })

  it('resolves again for work added after the lineup was idle', async () => {
    const lineup = createLineup()
    await lineup.add({ run: () => 1 }).done
    await lineup.onIdle()

    const gate = deferred()
    lineup.add({ run: () => gate.promise })
    const idle = vi.fn()
    void lineup.onIdle().then(idle)
    await tick()
    expect(idle).not.toHaveBeenCalled()

    gate.resolve()
    await tick()
    expect(idle).toHaveBeenCalledOnce()
  })

  it('waits for a group to add and settle every spec', async () => {
    const lineup = createLineup()
    const gates = [deferred(), deferred()]
    const group = lineup.group(
      { mode: 'series' },
      gates.map((gate) => ({ run: () => gate.promise }))
    )
    const idle = vi.fn()
    void lineup.onIdle().then(idle)
    await tick()

    gates[0]?.resolve()
    await tick()
    expect(idle).not.toHaveBeenCalled()

    gates[1]?.resolve()
    await tick()
    expect(idle).toHaveBeenCalledOnce()
    expect((await group.done).status).toBe('succeeded')
  })
})

describe('close and retries', () => {
  const alwaysFails = () => {
    const errors: Error[] = []
    const run = vi.fn((): never => {
      const error = new Error(`attempt ${errors.length + 1}`)
      errors.push(error)
      throw error
    })
    return { run, errors }
  }

  it('lets retries run when called without options', async () => {
    const lineup = createLineup()
    const { run, errors } = alwaysFails()
    const handle = lineup.add({ retry: { retries: 2, delayMs: 100 }, run })
    await tick()

    const closed = vi.fn()
    void lineup.close().then(closed)
    await tick(100)
    expect(closed).not.toHaveBeenCalled()
    await tick(100)
    expect(await handle.done).toEqual({ status: 'failed', error: errors[2] })
    expect(run).toHaveBeenCalledTimes(3)
    expect(closed).toHaveBeenCalledOnce()
  })

  it("settles a task waiting to retry with its last attempt's failure under cancelWaiting", async () => {
    const lineup = createLineup()
    const { log } = record(lineup)
    const { run, errors } = alwaysFails()
    const handle = lineup.add({
      id: 't',
      retry: { retries: 3, delayMs: 1000 },
      run,
    })
    await tick()
    expect(lineup.get('t')?.retryAt).toBeTypeOf('number')

    await lineup.close({ cancelWaiting: true })
    expect(await handle.done).toEqual({ status: 'failed', error: errors[0] })
    expect(lineup.get('t')?.retryAt).toBeUndefined()
    expect(run).toHaveBeenCalledOnce()
    expect(log).toEqual(['queued:t', 'started:t', 'retrying:t', 'settled:t'])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('does not retry an attempt that fails after close cancelled waiting tasks', async () => {
    const lineup = createLineup()
    const gate = deferred()
    const error = new Error('late')
    const run = vi.fn(async () => {
      await gate.promise
      throw error
    })
    const handle = lineup.add({ retry: { retries: 3, delayMs: 0 }, run })
    await tick()

    const closing = lineup.close({ cancelWaiting: true })
    gate.resolve()
    expect(await handle.done).toEqual({ status: 'failed', error })
    await closing
    expect(run).toHaveBeenCalledOnce()
  })

  it('settles a task waiting to retry with its last failure at the deadline', async () => {
    const lineup = createLineup()
    const { run, errors } = alwaysFails()
    const handle = lineup.add({ retry: { retries: 3, delayMs: 5000 }, run })
    await tick()

    const closed = vi.fn()
    void lineup.close({ abortAfterMs: 1000 }).then(closed)
    await tick(1000)
    expect(await handle.done).toEqual({ status: 'failed', error: errors[0] })
    expect(closed).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('the longest deadline a timer can wait', () => {
  it('accepts an abortAfterMs of 2147483647', async () => {
    const lineup = createLineup()
    const handle = lineup.add({ run: untilAborted })
    await tick()
    expect(() => lineup.close({ abortAfterMs: 2_147_483_647 })).not.toThrow()
    await tick(1000)
    expect(lineup.get(handle.id)?.status).toBe('running')
    handle.cancel()
  })
})
