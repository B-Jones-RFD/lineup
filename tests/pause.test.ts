import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createLineup } from '../src/index.js'
import { deferred, record, tick } from './test-utils.js'

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('pause and resume', () => {
  it('stops any waiting task from starting, while running ones carry on', async () => {
    const lineup = createLineup({ concurrency: 2 })
    const gate = deferred()
    let signal: AbortSignal | undefined
    const running = lineup.add({
      id: 'a',
      run: (context) => {
        signal = context.signal
        return gate.promise
      },
    })
    await tick()
    lineup.pause()
    lineup.add({ id: 'b', run: () => 'b' })
    await tick()
    expect(lineup.get('b')?.status).toBe('queued')

    gate.resolve()
    expect((await running.done).status).toBe('succeeded')
    expect(signal?.aborted).toBe(false)
    await tick()
    expect(lineup.get('b')?.status).toBe('queued')

    lineup.resume()
    expect(lineup.get('b')?.status).toBe('queued')
    await tick()
    expect(lineup.get('b')?.status).toBe('succeeded')
  })

  it('holds back tasks added before the pause that have yet to start', async () => {
    const lineup = createLineup()
    const run = vi.fn()
    lineup.add({ run })
    lineup.pause()
    await tick()
    expect(run).not.toHaveBeenCalled()
    lineup.resume()
    await tick()
    expect(run).toHaveBeenCalledOnce()
  })

  it("stops only that key's tasks with a key, and starts the tasks behind them", async () => {
    const lineup = createLineup()
    const { log } = record(lineup)
    lineup.add({ id: 'a', key: 'k', run: () => 'a' })
    lineup.add({ id: 'b', key: 'other', run: () => 'b' })
    lineup.add({ id: 'c', run: () => 'c' })
    lineup.pause('k')
    await tick()
    expect(lineup.get('a')?.status).toBe('queued')
    expect(lineup.get('a')?.position).toBe(1)
    expect(lineup.get('b')?.status).toBe('succeeded')
    expect(lineup.get('c')?.status).toBe('succeeded')

    lineup.resume('k')
    await tick()
    expect(lineup.get('a')?.status).toBe('succeeded')
    expect(log.filter((line) => line.startsWith('started'))).toEqual([
      'started:b',
      'started:c',
      'started:a',
    ])
  })

  it('lets a running task with a paused key carry on', async () => {
    const lineup = createLineup()
    const gate = deferred()
    const handle = lineup.add({ key: 'k', run: () => gate.promise })
    await tick()
    lineup.pause('k')
    gate.resolve()
    expect((await handle.done).status).toBe('succeeded')
  })

  it('keeps a paused key paused when the whole lineup resumes', async () => {
    const lineup = createLineup()
    lineup.pause()
    lineup.pause('k')
    lineup.add({ id: 'a', key: 'k', run: () => 'a' })
    lineup.add({ id: 'b', run: () => 'b' })
    lineup.resume()
    await tick()
    expect(lineup.get('a')?.status).toBe('queued')
    expect(lineup.get('b')?.status).toBe('succeeded')
  })

  it('treats a pause as a switch: pausing twice and resuming once resumes', async () => {
    const lineup = createLineup()
    lineup.pause()
    lineup.pause()
    lineup.add({ id: 'a', run: () => 'a' })
    lineup.resume()
    await tick()
    expect(lineup.get('a')?.status).toBe('succeeded')
  })

  it('does nothing when resuming what is not paused', async () => {
    const lineup = createLineup()
    lineup.resume()
    lineup.resume('k')
    expect(lineup.isPaused()).toBe(false)
    expect(lineup.isPaused('k')).toBe(false)
    expect(await lineup.add({ run: () => 'ran' }).done).toEqual({
      status: 'succeeded',
      value: 'ran',
    })
  })
})

describe('isPaused', () => {
  it('reports the whole lineup and each key as separate switches', () => {
    const lineup = createLineup()
    expect(lineup.isPaused()).toBe(false)
    expect(lineup.isPaused('k')).toBe(false)

    lineup.pause()
    expect(lineup.isPaused()).toBe(true)
    expect(lineup.isPaused('k')).toBe(false)

    lineup.pause('k')
    expect(lineup.isPaused('k')).toBe(true)
    expect(lineup.isPaused('other')).toBe(false)

    lineup.resume()
    expect(lineup.isPaused()).toBe(false)
    expect(lineup.isPaused('k')).toBe(true)

    lineup.resume('k')
    expect(lineup.isPaused('k')).toBe(false)
  })
})

describe('pauses and retries', () => {
  const failsOnce = () => {
    let calls = 0
    return vi.fn((): string => {
      calls++
      if (calls === 1) throw new Error('first attempt')
      return 'retried'
    })
  }

  it('holds a retry that comes due during a pause until resumed', async () => {
    const lineup = createLineup()
    const run = failsOnce()
    const handle = lineup.add({
      id: 't',
      retry: { retries: 1, delayMs: 100 },
      run,
    })
    await tick()
    lineup.pause()
    await tick(100)
    expect(run).toHaveBeenCalledOnce()
    expect(lineup.get('t')).toMatchObject({ status: 'running', attempt: 1 })

    lineup.resume()
    await tick()
    expect(await handle.done).toEqual({ status: 'succeeded', value: 'retried' })
  })

  it('holds a due retry when its key is paused, and starts other work meanwhile', async () => {
    const lineup = createLineup()
    const run = failsOnce()
    const handle = lineup.add({
      key: 'k',
      retry: { retries: 1, delayMs: 100 },
      run,
    })
    await tick()
    lineup.pause('k')
    await tick(100)
    const other = lineup.add({ run: () => 'other' })
    await tick()
    expect(await other.done).toEqual({ status: 'succeeded', value: 'other' })
    expect(run).toHaveBeenCalledOnce()

    lineup.resume('k')
    await tick()
    expect(await handle.done).toEqual({ status: 'succeeded', value: 'retried' })
  })

  it('starts a retry that came due during a pause ahead of the waiting tasks', async () => {
    const lineup = createLineup()
    const { log } = record(lineup)
    lineup.add({
      id: 'a',
      retry: { retries: 1, delayMs: 100 },
      run: failsOnce(),
    })
    await tick()
    lineup.pause()
    lineup.add({ id: 'b', run: () => 'b' })
    await tick(100)
    lineup.resume()
    await tick()
    expect(log.filter((line) => line.startsWith('started'))).toEqual([
      'started:a',
      'started:a',
      'started:b',
    ])
  })
})

describe('pauses, onIdle and close', () => {
  it('keeps onIdle pending while paused tasks wait', async () => {
    const lineup = createLineup()
    lineup.pause()
    lineup.add({ run: () => 1 })
    const idle = vi.fn()
    void lineup.onIdle().then(idle)
    await tick(1000)
    expect(idle).not.toHaveBeenCalled()
    lineup.resume()
    await tick()
    expect(idle).toHaveBeenCalledOnce()
  })

  it('makes close wait for resume, without resuming', async () => {
    const lineup = createLineup()
    lineup.pause()
    const handle = lineup.add({ run: () => 1 })
    const closed = vi.fn()
    void lineup.close().then(closed)
    await tick(1000)
    expect(closed).not.toHaveBeenCalled()
    expect(lineup.isPaused()).toBe(true)

    lineup.resume()
    await tick()
    expect(await handle.done).toEqual({ status: 'succeeded', value: 1 })
    expect(closed).toHaveBeenCalledOnce()
  })

  it('lets close finish a paused lineup with cancelWaiting', async () => {
    const lineup = createLineup()
    lineup.pause()
    const handle = lineup.add({ run: () => 1 })
    await lineup.close({ cancelWaiting: true })
    expect(await handle.done).toMatchObject({
      status: 'cancelled',
      started: false,
    })
  })

  it('lets close finish a paused lineup at its deadline', async () => {
    const lineup = createLineup()
    lineup.pause('k')
    const handle = lineup.add({ key: 'k', run: () => 1 })
    const closed = vi.fn()
    void lineup.close({ abortAfterMs: 100 }).then(closed)
    await tick(99)
    expect(closed).not.toHaveBeenCalled()
    await tick(1)
    expect(await handle.done).toMatchObject({
      status: 'cancelled',
      started: false,
    })
    expect(closed).toHaveBeenCalledOnce()
  })
})
