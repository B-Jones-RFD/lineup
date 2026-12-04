import { afterEach, describe, expect, it, vi } from 'vitest'
import { createLineup } from '../src/index.js'
import type { TaskContext } from '../src/index.js'
import { deferred, flush, record, untilAborted } from './test-utils.js'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('createLineup options', () => {
  it('runs one task at a time by default', async () => {
    const lineup = createLineup()
    const first = deferred()
    lineup.add({ id: 'a', run: () => first.promise })
    lineup.add({ id: 'b', run: () => undefined })
    await flush()
    expect(lineup.get('a')?.status).toBe('running')
    expect(lineup.get('b')?.status).toBe('queued')
  })

  it('keeps 100 settled tasks by default', async () => {
    const lineup = createLineup()
    for (let i = 0; i < 101; i++) lineup.add({ id: `t${i}`, run: () => i })
    await flush()
    expect(lineup.get('t0')).toBeUndefined()
    expect(lineup.get('t1')?.status).toBe('succeeded')
    expect(lineup.get('t100')?.status).toBe('succeeded')
  })

  it('accepts Infinity as the concurrency', async () => {
    const lineup = createLineup({ concurrency: Infinity })
    const gate = deferred()
    for (let i = 0; i < 5; i++) lineup.add({ run: () => gate.promise })
    await flush()
    expect(lineup.snapshot().every((task) => task.status === 'running')).toBe(
      true
    )
  })

  it.each([0, -1, 1.5, NaN, -Infinity, '2', null])(
    'throws a TypeError for concurrency %s',
    (value) => {
      expect(() => createLineup({ concurrency: value as number })).toThrow(
        TypeError
      )
      expect(() => createLineup({ concurrency: value as number })).toThrow(
        `concurrency must be a positive integer or Infinity; got ${
          typeof value === 'string' ? JSON.stringify(value) : String(value)
        }`
      )
    }
  )

  it.each([-1, 0.5, Infinity, NaN, '3'])(
    'throws a TypeError for retainSettled %s',
    (value) => {
      expect(() => createLineup({ retainSettled: value as number })).toThrow(
        TypeError
      )
      expect(() => createLineup({ retainSettled: value as number })).toThrow(
        /^retainSettled must be a non-negative integer; got /
      )
    }
  )
})

describe('order and concurrency', () => {
  it('starts tasks in the order they were added, at most concurrency at a time', async () => {
    const lineup = createLineup({ concurrency: 2 })
    const gates = [deferred(), deferred(), deferred(), deferred()]
    const started: string[] = []
    gates.forEach((gate, i) =>
      lineup.add({
        id: `t${i}`,
        run: () => {
          started.push(`t${i}`)
          return gate.promise
        },
      })
    )
    await flush()
    expect(started).toEqual(['t0', 't1'])

    gates[1]?.resolve()
    await flush()
    expect(started).toEqual(['t0', 't1', 't2'])

    gates[0]?.resolve()
    await flush()
    expect(started).toEqual(['t0', 't1', 't2', 't3'])
  })

  it('does not run a task before add returns', async () => {
    const lineup = createLineup()
    const run = vi.fn()
    lineup.add({ run })
    expect(run).not.toHaveBeenCalled()
    await flush()
    expect(run).toHaveBeenCalledOnce()
  })

  it('gives each task its id and signal', async () => {
    const lineup = createLineup()
    let seen: TaskContext<unknown> | undefined
    lineup.add({ id: 'job', run: (context) => void (seen = context) })
    await flush()
    expect(seen?.id).toBe('job')
    expect(seen?.signal.aborted).toBe(false)
  })
})

describe('keys', () => {
  it('never runs two tasks with the same key at once, and passes over a busy key', async () => {
    const lineup = createLineup({ concurrency: 3 })
    const a = deferred()
    lineup.add({ id: 'a', key: 'k', run: () => a.promise })
    lineup.add({ id: 'b', key: 'k', run: () => undefined })
    lineup.add({ id: 'c', run: () => deferred().promise })
    await flush()
    expect(lineup.get('a')?.status).toBe('running')
    expect(lineup.get('b')?.status).toBe('queued')
    expect(lineup.get('c')?.status).toBe('running')
    expect(lineup.get('b')?.position).toBe(1)

    a.resolve()
    await flush()
    expect(lineup.get('b')?.status).toBe('succeeded')
  })

  it('reports whether a key has a waiting or running task', async () => {
    const lineup = createLineup()
    const gate = deferred()
    lineup.add({ key: 'running', run: () => gate.promise })
    lineup.add({ key: 'waiting', run: () => undefined })
    await flush()
    expect(lineup.isActive('running')).toBe(true)
    expect(lineup.isActive('waiting')).toBe(true)
    expect(lineup.isActive('other')).toBe(false)

    gate.resolve()
    await flush()
    expect(lineup.isActive('running')).toBe(false)
    expect(lineup.isActive('waiting')).toBe(false)
  })
})

describe('ids', () => {
  it('generates task-1, task-2, … and skips ids already held', async () => {
    const lineup = createLineup({ concurrency: Infinity })
    lineup.add({ id: 'task-2', run: () => undefined })
    expect(lineup.add({ run: () => undefined }).id).toBe('task-1')
    expect(lineup.add({ run: () => undefined }).id).toBe('task-3')
  })

  it('refuses the id of a waiting task', () => {
    const lineup = createLineup()
    lineup.add({ run: () => deferred().promise })
    lineup.add({ id: 'dup', run: () => undefined })
    expect(lineup.get('dup')?.status).toBe('queued')
    expect(() => lineup.add({ id: 'dup', run: () => undefined })).toThrow(
      'The lineup already holds a task with id "dup"'
    )
  })

  it('refuses the id of a running task', async () => {
    const lineup = createLineup()
    lineup.add({ id: 'dup', run: () => deferred().promise })
    await flush()
    expect(lineup.get('dup')?.status).toBe('running')
    expect(() => lineup.add({ id: 'dup', run: () => undefined })).toThrow(
      'The lineup already holds a task with id "dup"'
    )
  })

  it('refuses the id of a settled task it still keeps', async () => {
    const lineup = createLineup()
    lineup.add({ id: 'done', run: () => undefined })
    await flush()
    expect(() => lineup.add({ id: 'done', run: () => undefined })).toThrow(
      /"done"/
    )
  })
})

describe('cancel', () => {
  it('removes a waiting task, which settles as cancelled without starting', async () => {
    const lineup = createLineup()
    lineup.add({ run: () => deferred().promise })
    const run = vi.fn()
    const handle = lineup.add({ id: 'w', run })
    await flush()

    expect(lineup.cancel('w')).toBe('removed')
    const outcome = await handle.done
    expect(outcome).toMatchObject({ status: 'cancelled', started: false })
    expect(
      outcome.status === 'cancelled' && (outcome.reason as Error).name
    ).toBe('AbortError')
    expect(lineup.get('w')?.status).toBe('cancelled')
    await flush()
    expect(run).not.toHaveBeenCalled()
  })

  it('aborts a running task, which settles as cancelled whatever it returns', async () => {
    const lineup = createLineup()
    const gate = deferred<number>()
    let signal: AbortSignal | undefined
    const handle = lineup.add({
      id: 'r',
      run: (context) => {
        signal = context.signal
        return gate.promise
      },
    })
    await flush()

    expect(lineup.cancel('r')).toBe('signalled')
    expect(signal?.aborted).toBe(true)
    expect(lineup.get('r')?.status).toBe('running')

    gate.resolve(42)
    expect(await handle.done).toEqual({
      status: 'cancelled',
      reason: signal?.reason,
      started: true,
    })
  })

  it('answers unknown for an id it does not hold, or a task already settled', async () => {
    const lineup = createLineup()
    expect(lineup.cancel('nope')).toBe('unknown')
    lineup.add({ id: 'done', run: () => undefined })
    await flush()
    expect(lineup.cancel('done')).toBe('unknown')
  })

  it('lets a handle cancel only its own task, not a later one with the same id', async () => {
    const lineup = createLineup({ retainSettled: 0 })
    const first = lineup.add({ id: 'same', run: () => undefined })
    await first.done
    const gate = deferred()
    lineup.add({ id: 'same', run: () => gate.promise })
    await flush()
    expect(first.cancel()).toBe('unknown')
    expect(lineup.get('same')?.status).toBe('running')
  })
})

describe('failures', () => {
  it('settles a task that throws as failed, and frees its slot', async () => {
    const lineup = createLineup()
    const error = new Error('boom')
    const failing = lineup.add({
      run: () => {
        throw error
      },
    })
    const next = lineup.add({ run: () => 'next' })
    expect(await failing.done).toEqual({ status: 'failed', error })
    expect(await next.done).toEqual({ status: 'succeeded', value: 'next' })
  })

  it('settles a task that rejects as failed', async () => {
    const lineup = createLineup()
    const handle = lineup.add({ run: () => Promise.reject('nope') })
    expect(await handle.done).toEqual({ status: 'failed', error: 'nope' })
  })
})

describe('look-up', () => {
  it('counts places in the queue from 1, and keeps the latest progress', async () => {
    const lineup = createLineup<number>()
    let report: ((progress: number) => void) | undefined
    lineup.add({
      id: 'r',
      run: (context) => {
        report = context.report
        return deferred().promise
      },
    })
    lineup.add({ id: 'w1', run: () => undefined })
    lineup.add({ id: 'w2', run: () => undefined })
    await flush()
    report?.(10)
    report?.(20)

    expect(
      lineup.snapshot().map(({ id, status, position, progress }) => ({
        id,
        status,
        position,
        progress,
      }))
    ).toEqual([
      { id: 'r', status: 'running', position: undefined, progress: 20 },
      { id: 'w1', status: 'queued', position: 1, progress: undefined },
      { id: 'w2', status: 'queued', position: 2, progress: undefined },
    ])
  })

  it('returns plain data with the times set as the task moves on', async () => {
    const lineup = createLineup<unknown, { label: string }>()
    const handle = lineup.add({
      id: 't',
      key: 'k',
      meta: { label: 'x' },
      run: () => undefined,
    })
    const queued = lineup.get('t')
    expect(queued).toMatchObject({
      id: 't',
      key: 'k',
      meta: { label: 'x' },
      groupId: undefined,
      startedAt: undefined,
      settledAt: undefined,
    })
    expect(queued?.queuedAt).toBeTypeOf('number')
    await handle.done
    const settled = lineup.get('t')
    expect(settled?.startedAt).toBeTypeOf('number')
    expect(settled?.settledAt).toBeTypeOf('number')
    expect(Object.getPrototypeOf(settled)).toBe(Object.prototype)
  })

  it('leaves settled tasks out of snapshot but finds them with get', async () => {
    const lineup = createLineup()
    await lineup.add({ id: 'gone', run: () => undefined }).done
    expect(lineup.snapshot()).toEqual([])
    expect(lineup.get('gone')?.status).toBe('succeeded')
  })

  it('keeps at most retainSettled settled tasks, dropping the oldest, whose ids can be used again', async () => {
    const lineup = createLineup({ concurrency: Infinity, retainSettled: 2 })
    for (const id of ['a', 'b', 'c']) lineup.add({ id, run: () => id })
    await flush()
    expect(lineup.get('a')).toBeUndefined()
    expect(lineup.get('b')?.status).toBe('succeeded')
    expect(lineup.get('c')?.status).toBe('succeeded')
    expect(() => lineup.add({ id: 'a', run: () => undefined })).not.toThrow()
  })

  it('keeps no settled tasks when retainSettled is 0', async () => {
    const lineup = createLineup({ retainSettled: 0 })
    await lineup.add({ id: 'a', run: () => undefined }).done
    expect(lineup.get('a')).toBeUndefined()
  })
})

describe('attempts and priority', () => {
  it('shows no attempt, no retry time and priority 0 on a waiting task', () => {
    const lineup = createLineup()
    lineup.add({ id: 'w', run: () => undefined })
    expect(lineup.get('w')).toMatchObject({
      status: 'queued',
      attempt: undefined,
      retryAt: undefined,
      priority: 0,
    })
  })

  it('counts the first attempt as 1, in the context and on the snapshot', async () => {
    const lineup = createLineup()
    let attempt: number | undefined
    const gate = deferred()
    const handle = lineup.add({
      id: 'r',
      run: (context) => {
        attempt = context.attempt
        return gate.promise
      },
    })
    await flush()
    expect(attempt).toBe(1)
    expect(lineup.get('r')).toMatchObject({
      status: 'running',
      attempt: 1,
      retryAt: undefined,
    })

    gate.resolve()
    await handle.done
    expect(lineup.get('r')).toMatchObject({
      status: 'succeeded',
      attempt: 1,
      retryAt: undefined,
    })
  })

  it("shows a spec's priority on the task's snapshots", async () => {
    const lineup = createLineup()
    const { events } = record(lineup)
    const handle = lineup.add({ id: 'p', priority: 5, run: () => undefined })
    expect(lineup.get('p')?.priority).toBe(5)
    await handle.done
    expect(events.map((event) => event.task.priority)).toEqual([5, 5, 5])
  })
})

describe('without retry or timeout options', () => {
  it('sends queued, started, progress and settled once for a task that succeeds', async () => {
    const lineup = createLineup<number>()
    const { log } = record(lineup)
    const handle = lineup.add({
      id: 't',
      run: ({ report }) => {
        report(50)
        return 'ok'
      },
    })
    expect(await handle.done).toEqual({ status: 'succeeded', value: 'ok' })
    expect(log).toEqual(['queued:t', 'started:t', 'progress:t:50', 'settled:t'])
  })

  it('makes one attempt and sends no retrying for a task that fails', async () => {
    const lineup = createLineup()
    const { log } = record(lineup)
    const error = new Error('boom')
    const run = vi.fn(() => {
      throw error
    })
    const handle = lineup.add({ id: 't', run })
    expect(await handle.done).toEqual({ status: 'failed', error })
    await flush()
    expect(run).toHaveBeenCalledOnce()
    expect(log).toEqual(['queued:t', 'started:t', 'settled:t'])
    expect(lineup.get('t')?.attempt).toBe(1)
  })

  it('makes one attempt and sends no retrying for a task cancelled while it runs', async () => {
    const lineup = createLineup()
    const { log } = record(lineup)
    const run = vi.fn(untilAborted)
    const handle = lineup.add({ id: 't', run })
    await flush()
    lineup.cancel('t')
    expect(await handle.done).toMatchObject({
      status: 'cancelled',
      started: true,
    })
    await flush()
    expect(run).toHaveBeenCalledOnce()
    expect(log).toEqual(['queued:t', 'started:t', 'settled:t'])
  })
})

describe('events', () => {
  it('sends queued, started, progress and settled in order', async () => {
    const lineup = createLineup<string>()
    const { log, events } = record(lineup)
    let report: ((progress: string) => void) | undefined
    const handle = lineup.add({
      id: 't',
      run: (context) => {
        report = context.report
        context.report('half')
        return 'value'
      },
    })
    await handle.done
    await flush()
    report?.('late')
    expect(log).toEqual([
      'queued:t',
      'started:t',
      'progress:t:half',
      'settled:t',
    ])
    expect(events.at(-1)).toMatchObject({
      type: 'settled',
      outcome: { status: 'succeeded', value: 'value' },
      task: { status: 'succeeded' },
    })
  })

  it('goes from queued to settled for a task cancelled while waiting', () => {
    const lineup = createLineup()
    const { log } = record(lineup)
    lineup.add({ id: 't', run: () => undefined })
    lineup.cancel('t')
    expect(log).toEqual(['queued:t', 'settled:t'])
  })

  it('keeps going when a listener throws, and re-throws its error in a microtask', async () => {
    const thrown: unknown[] = []
    const realQueueMicrotask = globalThis.queueMicrotask
    vi.stubGlobal('queueMicrotask', (callback: () => void) =>
      realQueueMicrotask(() => {
        try {
          callback()
        } catch (error) {
          thrown.push(error)
        }
      })
    )
    const lineup = createLineup()
    const error = new Error('listener')
    lineup.subscribe(() => {
      throw error
    })
    const { log } = record(lineup)
    const handle = lineup.add({ id: 't', run: () => 1 })
    expect(await handle.done).toEqual({ status: 'succeeded', value: 1 })
    await flush()
    expect(log).toEqual(['queued:t', 'started:t', 'settled:t'])
    expect(thrown).toEqual([error, error, error])
  })

  it('stops sending to a listener once it is removed', async () => {
    const lineup = createLineup()
    const listener = vi.fn()
    const unsubscribe = lineup.subscribe(listener)
    lineup.add({ run: () => undefined })
    unsubscribe()
    await flush()
    expect(listener).toHaveBeenCalledOnce()
  })
})

describe('listeners that change the lineup', () => {
  it('sends every listener queued before settled when an earlier listener cancels the task', () => {
    const lineup = createLineup()
    lineup.subscribe((event) => {
      if (event.type === 'queued') lineup.cancel(event.task.id)
    })
    const { log, events } = record(lineup)
    lineup.add({ id: 't', run: () => undefined })
    expect(log).toEqual(['queued:t', 'settled:t'])
    expect(events[0]?.task.status).toBe('queued')
  })

  it('does not call a listener removed by another during the same event', () => {
    const lineup = createLineup()
    const second = vi.fn()
    let unsubscribeSecond = (): void => undefined
    lineup.subscribe(() => unsubscribeSecond())
    unsubscribeSecond = lineup.subscribe(second)
    lineup.add({ run: () => undefined })
    expect(second).not.toHaveBeenCalled()
  })

  it('delivers each event once to a listener subscribed twice', () => {
    const lineup = createLineup()
    const listener = vi.fn()
    lineup.subscribe(listener)
    lineup.subscribe(listener)
    lineup.add({ run: () => undefined })
    expect(listener).toHaveBeenCalledOnce()
  })
})

describe('specs built from a class', () => {
  it('calls run on the spec, so it keeps the spec as this', async () => {
    class Double {
      value = 21
      run(): number {
        return this.value * 2
      }
    }
    const lineup = createLineup()
    expect(await lineup.add(new Double()).done).toEqual({
      status: 'succeeded',
      value: 42,
    })
  })
})
