import { describe, expect, it, vi } from 'vitest'
import { createLineup } from '../src/index.js'
import type { GroupOptions, TaskSpec } from '../src/index.js'
import { deferred, flush, record, untilAborted } from './test-utils.js'

type Spec = TaskSpec<unknown, undefined, unknown>

describe('series groups', () => {
  it('adds each spec only after the one before it settles', async () => {
    const lineup = createLineup({ concurrency: Infinity })
    const { log } = record(lineup)
    const gates = [deferred(), deferred(), deferred()]
    const specs: Spec[] = gates.map((gate, i) => ({
      id: `s${i}`,
      run: () => gate.promise,
    }))
    const group = lineup.group({ mode: 'series' }, specs)
    await flush()
    expect(lineup.get('s0')?.status).toBe('running')
    expect(lineup.get('s1')).toBeUndefined()

    gates[0]?.resolve()
    await flush()
    expect(lineup.get('s1')?.status).toBe('running')
    expect(lineup.get('s2')).toBeUndefined()

    gates[1]?.resolve()
    gates[2]?.resolve()
    await group.done
    expect(log).toEqual([
      'queued:s0',
      'started:s0',
      'settled:s0',
      'queued:s1',
      'started:s1',
      'settled:s1',
      'queued:s2',
      'started:s2',
      'settled:s2',
    ])
  })

  it('settles succeeded with each outcome in spec order', async () => {
    const lineup = createLineup()
    const group = lineup.group({ mode: 'series' }, [
      { run: () => 'a' },
      { run: async () => 'b' },
    ])
    expect(await group.done).toEqual({
      status: 'succeeded',
      outcomes: [
        { status: 'succeeded', value: 'a' },
        { status: 'succeeded', value: 'b' },
      ],
    })
  })

  it('settles failed when a task fails, and by default runs the rest', async () => {
    const lineup = createLineup()
    const error = new Error('boom')
    const group = lineup.group({ mode: 'series' }, [
      {
        run: () => {
          throw error
        },
      },
      { run: () => 'after' },
    ])
    expect(await group.done).toEqual({
      status: 'failed',
      outcomes: [
        { status: 'failed', error },
        { status: 'succeeded', value: 'after' },
      ],
    })
  })

  it('settles an empty group as succeeded, after group returns', async () => {
    const lineup = createLineup()
    const then = vi.fn()
    const group = lineup.group({ id: 'empty', mode: 'series' }, [])
    void group.done.then(then)
    expect(() => lineup.group({ id: 'empty', mode: 'series' }, [])).toThrow(
      /"empty"/
    )
    expect(await group.done).toEqual({ status: 'succeeded', outcomes: [] })
    expect(then).toHaveBeenCalledOnce()
  })
})

describe('group tasks in the lineup', () => {
  it("applies the lineup's concurrency to group tasks", async () => {
    const lineup = createLineup({ concurrency: 1 })
    const gate = deferred()
    lineup.add({ id: 'solo', run: () => gate.promise })
    lineup.group({ id: 'g', mode: 'series' }, [{ run: () => undefined }])
    await flush()
    expect(lineup.get('g:0')?.status).toBe('queued')
    gate.resolve()
    await flush()
    expect(lineup.get('g:0')?.status).toBe('succeeded')
  })

  it("applies the lineup's keys to group tasks", async () => {
    const lineup = createLineup({ concurrency: Infinity })
    const gate = deferred()
    lineup.add({ id: 'holder', key: 'k', run: () => gate.promise })
    lineup.group({ id: 'g', mode: 'series' }, [
      { key: 'k', run: () => undefined },
    ])
    await flush()
    expect(lineup.get('g:0')?.status).toBe('queued')
    gate.resolve()
    await flush()
    expect(lineup.get('g:0')?.status).toBe('succeeded')
  })

  it('puts groupId on snapshots and events of group tasks only', async () => {
    const lineup = createLineup({ concurrency: Infinity })
    const { events } = record(lineup)
    const gate = deferred()
    lineup.add({ id: 'solo', run: () => gate.promise })
    lineup.group({ id: 'g', mode: 'series' }, [{ run: () => gate.promise }])
    await flush()
    expect(lineup.get('g:0')?.groupId).toBe('g')
    expect(lineup.get('solo')?.groupId).toBeUndefined()
    expect(
      lineup.snapshot().map(({ id, groupId }) => ({ id, groupId }))
    ).toEqual([
      { id: 'solo', groupId: undefined },
      { id: 'g:0', groupId: 'g' },
    ])
    gate.resolve()
    await flush()
    for (const event of events) {
      expect(event.task.groupId).toBe(
        event.task.id === 'solo' ? undefined : 'g'
      )
    }
    expect(events.filter((event) => event.task.groupId === 'g')).toHaveLength(3)
  })
})

describe('group ids', () => {
  it('generates group-1, group-2, … and <groupId>:<index> for tasks without an id', async () => {
    const lineup = createLineup({ concurrency: Infinity })
    const first = lineup.group({ mode: 'series' }, [{ run: () => undefined }])
    const second = lineup.group({ mode: 'series' }, [
      { id: 'own', run: () => undefined },
      { run: () => undefined },
    ])
    expect(first.id).toBe('group-1')
    expect(second.id).toBe('group-2')
    await Promise.all([first.done, second.done])
    expect(lineup.get('group-1:0')?.status).toBe('succeeded')
    expect(lineup.get('own')?.groupId).toBe('group-2')
    expect(lineup.get('group-2:1')?.status).toBe('succeeded')
  })

  it('uses the id it is given', () => {
    const lineup = createLineup()
    expect(lineup.group({ id: 'nightly', mode: 'series' }, []).id).toBe(
      'nightly'
    )
  })

  it('lets a settled group id be used again', async () => {
    const lineup = createLineup({ retainSettled: 0 })
    await lineup.group({ id: 'again', mode: 'series' }, [
      { run: () => undefined },
    ]).done
    expect(() =>
      lineup.group({ id: 'again', mode: 'series' }, [{ run: () => undefined }])
    ).not.toThrow()
  })

  it('refuses the id of an unsettled group, adding nothing', () => {
    const lineup = createLineup()
    lineup.group({ id: 'g', mode: 'series' }, [
      { run: () => deferred().promise },
    ])
    expect(() =>
      lineup.group({ id: 'g', mode: 'series' }, [
        { id: 'x', run: () => undefined },
      ])
    ).toThrow('The lineup already has an unsettled group with id "g"')
    expect(lineup.get('x')).toBeUndefined()
  })

  it('refuses two specs with the same id, adding nothing', () => {
    const lineup = createLineup()
    expect(() =>
      lineup.group({ mode: 'parallel' }, [
        { id: 'a', run: () => undefined },
        { id: 'b', run: () => undefined },
        { id: 'a', run: () => undefined },
      ])
    ).toThrow(`Two of the group's specs have the id "a"`)
    expect(lineup.get('a')).toBeUndefined()
    expect(lineup.snapshot()).toEqual([])
  })

  it('refuses a spec id the lineup already holds, adding nothing', () => {
    const lineup = createLineup()
    lineup.add({ id: 'taken', run: () => undefined })
    expect(() =>
      lineup.group({ id: 'g', mode: 'series' }, [
        { id: 'first', run: () => undefined },
        { id: 'taken', run: () => undefined },
      ])
    ).toThrow('The lineup already holds a task with id "taken"')
    expect(lineup.get('first')).toBeUndefined()
    // The refused group's id was never taken.
    expect(() => lineup.group({ id: 'g', mode: 'series' }, [])).not.toThrow()
  })
})

describe('group options', () => {
  const invalid: [string, GroupOptions, string][] = [
    [
      'mode',
      { mode: 'both' } as unknown as GroupOptions,
      'mode must be "series" or "parallel"; got "both"',
    ],
    [
      'a missing mode',
      {} as GroupOptions,
      'mode must be "series" or "parallel"; got undefined',
    ],
    [
      'limit 0',
      { mode: 'parallel', limit: 0 },
      'limit must be a positive integer or Infinity; got 0',
    ],
    [
      'limit -1',
      { mode: 'parallel', limit: -1 },
      'limit must be a positive integer or Infinity; got -1',
    ],
    [
      'limit 1.5',
      { mode: 'parallel', limit: 1.5 },
      'limit must be a positive integer or Infinity; got 1.5',
    ],
    [
      'limit NaN',
      { mode: 'parallel', limit: NaN },
      'limit must be a positive integer or Infinity; got NaN',
    ],
    [
      'limit with series',
      { mode: 'series', limit: 2 },
      'limit is only for parallel groups; got 2 with mode "series"',
    ],
    [
      'onFailure',
      { mode: 'series', onFailure: 'retry' } as unknown as GroupOptions,
      'onFailure must be "continue" or "stop"; got "retry"',
    ],
    [
      'an empty id',
      { id: '', mode: 'series' },
      'id must be a non-empty string; got ""',
    ],
    [
      'a numeric id',
      { id: 7, mode: 'series' } as unknown as GroupOptions,
      'id must be a non-empty string; got 7',
    ],
  ]

  it.each(invalid)(
    'throws a TypeError for %s, adding nothing',
    (_name, options, message) => {
      const lineup = createLineup()
      const spec: Spec = { id: 'x', run: () => undefined }
      expect(() => lineup.group(options, [spec])).toThrow(TypeError)
      expect(() => lineup.group(options, [spec])).toThrow(message)
      expect(lineup.get('x')).toBeUndefined()
    }
  )

  it('throws a TypeError when specs is not an array', () => {
    const lineup = createLineup()
    expect(() =>
      lineup.group({ mode: 'series' }, 'nope' as unknown as Spec[])
    ).toThrow(new TypeError('specs must be an array; got "nope"'))
  })

  it('accepts Infinity as a parallel limit', () => {
    const lineup = createLineup()
    expect(() =>
      lineup.group({ mode: 'parallel', limit: Infinity }, [])
    ).not.toThrow()
  })
})

describe('parallel groups', () => {
  it('keeps at most limit of its tasks in the lineup at once', async () => {
    const lineup = createLineup({ concurrency: Infinity })
    const gates = [deferred(), deferred(), deferred(), deferred()]
    let most = 0
    lineup.subscribe(() => {
      const held = lineup.snapshot().filter((task) => task.groupId === 'p')
      most = Math.max(most, held.length)
    })
    const group = lineup.group(
      { id: 'p', mode: 'parallel', limit: 2 },
      gates.map((gate) => ({ run: () => gate.promise }))
    )
    await flush()
    expect(lineup.snapshot().map((task) => task.id)).toEqual(['p:0', 'p:1'])

    gates[1]?.resolve()
    await flush()
    expect(lineup.snapshot().map((task) => task.id)).toEqual(['p:0', 'p:2'])

    for (const gate of gates) gate.resolve()
    expect((await group.done).status).toBe('succeeded')
    expect(most).toBe(2)
  })

  it('adds every spec at once without a limit, leaving the lineup to cap them', async () => {
    const lineup = createLineup({ concurrency: 2 })
    const gate = deferred()
    lineup.group(
      { id: 'p', mode: 'parallel' },
      [0, 1, 2, 3].map(() => ({ run: () => gate.promise }))
    )
    expect(lineup.snapshot()).toHaveLength(4)
    await flush()
    expect(lineup.snapshot().map((task) => task.status)).toEqual([
      'running',
      'running',
      'queued',
      'queued',
    ])
    gate.resolve()
  })
})

describe('onFailure', () => {
  const error = new Error('boom')
  const fail = (): never => {
    throw error
  }

  it("skips the specs after a failure with 'stop' in series", async () => {
    const lineup = createLineup()
    const later = vi.fn()
    const group = lineup.group({ mode: 'series', onFailure: 'stop' }, [
      { run: () => 'first' },
      { run: fail },
      { run: later },
      { run: later },
    ])
    expect(await group.done).toEqual({
      status: 'failed',
      outcomes: [
        { status: 'succeeded', value: 'first' },
        { status: 'failed', error },
        { status: 'skipped' },
        { status: 'skipped' },
      ],
    })
    expect(later).not.toHaveBeenCalled()
  })

  it("lets tasks already added finish with 'stop' in parallel, and skips the rest", async () => {
    const lineup = createLineup({ concurrency: Infinity })
    const slow = deferred<string>()
    const later = vi.fn()
    const group = lineup.group(
      { mode: 'parallel', limit: 2, onFailure: 'stop' },
      [{ run: () => slow.promise }, { run: fail }, { run: later }]
    )
    await flush()
    slow.resolve('slow')
    expect(await group.done).toEqual({
      status: 'failed',
      outcomes: [
        { status: 'succeeded', value: 'slow' },
        { status: 'failed', error },
        { status: 'skipped' },
      ],
    })
    expect(later).not.toHaveBeenCalled()
  })

  it.each([
    ['by default', {}],
    ["with 'continue'", { onFailure: 'continue' as const }],
  ])('runs every spec after a failure %s', async (_name, extra) => {
    const lineup = createLineup()
    const group = lineup.group({ mode: 'series', ...extra }, [
      { run: fail },
      { run: () => 'second' },
    ])
    expect(await group.done).toEqual({
      status: 'failed',
      outcomes: [
        { status: 'failed', error },
        { status: 'succeeded', value: 'second' },
      ],
    })
  })

  it("doesn't stop a 'stop' group when a member is cancelled on its own, but the group fails", async () => {
    const lineup = createLineup()
    const group = lineup.group({ id: 'g', mode: 'series', onFailure: 'stop' }, [
      { run: untilAborted },
      { run: () => 'second' },
    ])
    await flush()
    expect(lineup.cancel('g:0')).toBe('signalled')
    const { status, outcomes } = await group.done
    expect(status).toBe('failed')
    expect(outcomes[0]).toMatchObject({ status: 'cancelled', started: true })
    expect(outcomes[1]).toEqual({ status: 'succeeded', value: 'second' })
  })
})

describe('a spec id taken after group returns', () => {
  it('fails that spec without adding it or sending events', async () => {
    const lineup = createLineup({ concurrency: Infinity })
    const { log } = record(lineup)
    const first = deferred()
    const group = lineup.group({ id: 'g', mode: 'series' }, [
      { run: () => first.promise },
      { id: 'late', run: () => 'never' },
      { run: () => 'third' },
    ])
    const thief = deferred()
    lineup.add({ id: 'late', run: () => thief.promise })
    first.resolve()

    const { status, outcomes } = await group.done
    expect(status).toBe('failed')
    expect(outcomes[1]).toMatchObject({ status: 'failed' })
    const failed = outcomes[1] as { error: unknown }
    expect(failed.error).toBeInstanceOf(Error)
    expect((failed.error as Error).message).toBe(
      'The lineup already holds a task with id "late"'
    )
    expect(outcomes[2]).toEqual({ status: 'succeeded', value: 'third' })
    expect(log.filter((line) => line.endsWith(':late'))).toEqual([
      'queued:late',
      'started:late',
    ])
    expect(lineup.get('late')?.groupId).toBeUndefined()
    thief.resolve()
  })

  it("skips the rest with 'stop'", async () => {
    const lineup = createLineup({ concurrency: Infinity })
    const first = deferred()
    const group = lineup.group({ mode: 'series', onFailure: 'stop' }, [
      { run: () => first.promise },
      { id: 'late', run: () => 'never' },
      { run: () => 'third' },
    ])
    lineup.add({ id: 'late', run: () => deferred().promise })
    first.resolve()
    const { outcomes } = await group.done
    expect(outcomes.map((outcome) => outcome.status)).toEqual([
      'succeeded',
      'failed',
      'skipped',
    ])
  })
})

describe('cancelling a group', () => {
  it('aborts the running task of a series group and skips the rest', async () => {
    const lineup = createLineup()
    const later = vi.fn()
    const group = lineup.group({ id: 'g', mode: 'series' }, [
      { run: () => 'first' },
      { run: untilAborted },
      { run: later },
    ])
    await flush()
    expect(lineup.get('g:1')?.status).toBe('running')

    expect(group.cancel()).toBe(true)
    const { status, outcomes } = await group.done
    expect(status).toBe('cancelled')
    expect(outcomes[0]).toEqual({ status: 'succeeded', value: 'first' })
    expect(outcomes[1]).toMatchObject({ status: 'cancelled', started: true })
    expect(outcomes[2]).toEqual({ status: 'skipped' })
    expect(later).not.toHaveBeenCalled()
  })

  it('removes waiting tasks, aborts running ones and skips those never added in a parallel group', async () => {
    const lineup = createLineup({ concurrency: 1 })
    const signals: AbortSignal[] = []
    const group = lineup.group({ id: 'p', mode: 'parallel', limit: 2 }, [
      {
        run: (context) => {
          signals.push(context.signal)
          return untilAborted(context)
        },
      },
      { run: () => 'waiting' },
      { run: () => 'never added' },
    ])
    await flush()
    expect(lineup.get('p:0')?.status).toBe('running')
    expect(lineup.get('p:1')?.status).toBe('queued')

    expect(group.cancel()).toBe(true)
    expect(signals[0]?.aborted).toBe(true)
    expect(lineup.get('p:1')?.status).toBe('cancelled')

    const { status, outcomes } = await group.done
    expect(status).toBe('cancelled')
    expect(outcomes[0]).toMatchObject({ status: 'cancelled', started: true })
    expect(outcomes[1]).toMatchObject({ status: 'cancelled', started: false })
    expect(outcomes[2]).toEqual({ status: 'skipped' })
    expect(lineup.get('p:2')).toBeUndefined()
  })

  it('settles only once a running task that ignores its signal returns', async () => {
    const lineup = createLineup()
    const stubborn = deferred<string>()
    const group = lineup.group({ mode: 'series' }, [
      { run: () => stubborn.promise },
    ])
    await flush()
    const settledWith = vi.fn()
    void group.done.then(settledWith)
    group.cancel()
    await flush()
    expect(settledWith).not.toHaveBeenCalled()

    stubborn.resolve('done anyway')
    await flush()
    expect(settledWith).toHaveBeenCalledWith({
      status: 'cancelled',
      outcomes: [
        expect.objectContaining({ status: 'cancelled', started: true }),
      ],
    })
  })

  it('answers true the first time and false after, and does nothing to a settled group', async () => {
    const lineup = createLineup()
    const running = lineup.group({ mode: 'series' }, [{ run: untilAborted }])
    await flush()
    expect(running.cancel()).toBe(true)
    expect(running.cancel()).toBe(false)
    await running.done

    const finished = lineup.group({ mode: 'series' }, [{ run: () => 1 }])
    const outcome = await finished.done
    expect(finished.cancel()).toBe(false)
    expect(await finished.done).toBe(outcome)
    expect(outcome.status).toBe('succeeded')
  })

  it('cancels an empty group that has not settled yet', async () => {
    const lineup = createLineup()
    const group = lineup.group({ mode: 'parallel' }, [])
    expect(group.cancel()).toBe(true)
    expect(await group.done).toEqual({ status: 'cancelled', outcomes: [] })
  })

  it("leaves the lineup's other tasks alone", async () => {
    const lineup = createLineup({ concurrency: Infinity })
    const other = deferred<string>()
    const solo = lineup.add({ id: 'solo', run: () => other.promise })
    const group = lineup.group({ mode: 'parallel' }, [{ run: untilAborted }])
    await flush()
    group.cancel()
    await group.done
    expect(lineup.get('solo')?.status).toBe('running')
    other.resolve('fine')
    expect(await solo.done).toEqual({ status: 'succeeded', value: 'fine' })
  })

  it('frees the group id once the cancelled group settles', async () => {
    const lineup = createLineup({ retainSettled: 0 })
    const group = lineup.group({ id: 'again', mode: 'series' }, [
      { run: untilAborted },
    ])
    await flush()
    group.cancel()
    expect(() => lineup.group({ id: 'again', mode: 'series' }, [])).toThrow(
      /"again"/
    )
    await group.done
    expect(() =>
      lineup.group({ id: 'again', mode: 'series' }, [])
    ).not.toThrow()
  })
})

describe('review fixes', () => {
  it('cancels a task added at the moment a queued listener cancels its group', async () => {
    const lineup = createLineup()
    const second = vi.fn()
    let groupCancel = (): boolean => false
    lineup.subscribe((event) => {
      if (event.type === 'queued' && event.task.id === 'g:1') groupCancel()
    })
    const group = lineup.group({ id: 'g', mode: 'series' }, [
      { run: () => 'first' },
      { run: second },
      { run: () => 'third' },
    ])
    groupCancel = group.cancel
    const { status, outcomes } = await group.done
    expect(status).toBe('cancelled')
    expect(outcomes).toEqual([
      { status: 'succeeded', value: 'first' },
      expect.objectContaining({ status: 'cancelled', started: false }),
      { status: 'skipped' },
    ])
    await flush()
    expect(second).not.toHaveBeenCalled()
    expect(lineup.get('g:1')?.status).toBe('cancelled')
  })

  it('runs a spec built from a class, keeping it as this', async () => {
    class Greeting {
      name = 'group'
      run(): string {
        return `hello ${this.name}`
      }
    }
    const lineup = createLineup()
    const { outcomes } = await lineup.group({ mode: 'series' }, [
      new Greeting(),
    ]).done
    expect(outcomes).toEqual([{ status: 'succeeded', value: 'hello group' }])
  })

  it('throws a TypeError for a null limit', () => {
    const lineup = createLineup()
    expect(() =>
      lineup.group({ mode: 'parallel', limit: null as unknown as number }, [])
    ).toThrow(
      new TypeError('limit must be a positive integer or Infinity; got null')
    )
  })

  it("doesn't generate an id a group has kept for a spec it has yet to add", async () => {
    const lineup = createLineup()
    const first = deferred()
    const group = lineup.group({ mode: 'series' }, [
      { run: () => first.promise },
      { id: 'task-1', run: () => 'kept' },
    ])
    expect(lineup.add({ run: () => undefined }).id).toBe('task-2')
    first.resolve()
    const { status, outcomes } = await group.done
    expect(status).toBe('succeeded')
    expect(outcomes[1]).toEqual({ status: 'succeeded', value: 'kept' })
  })

  it('refuses a spec id another unsettled group has yet to add, adding nothing', () => {
    const lineup = createLineup()
    lineup.group({ id: 'a', mode: 'series' }, [
      { run: () => deferred().promise },
      { id: 'shared', run: () => undefined },
    ])
    expect(() =>
      lineup.group({ id: 'b', mode: 'series' }, [
        { id: 'shared', run: () => undefined },
      ])
    ).toThrow(
      'Another unsettled group has a spec with id "shared" still to add'
    )
    expect(lineup.get('shared')).toBeUndefined()
  })
})

describe('closing the lineup', () => {
  it('lets a group created before close keep adding its specs', async () => {
    const lineup = createLineup()
    const first = deferred()
    const group = lineup.group({ mode: 'series' }, [
      { run: () => first.promise },
      { run: () => 'second' },
      { run: () => 'third' },
    ])
    await flush()
    const closing = lineup.close()
    first.resolve()
    expect(await group.done).toEqual({
      status: 'succeeded',
      outcomes: [
        { status: 'succeeded', value: undefined },
        { status: 'succeeded', value: 'second' },
        { status: 'succeeded', value: 'third' },
      ],
    })
    await closing
  })

  it('skips the specs a series group never added when close cancels waiting tasks', async () => {
    const lineup = createLineup()
    const first = deferred()
    const later = vi.fn()
    const group = lineup.group({ mode: 'series' }, [
      { run: () => first.promise },
      { run: later },
      { run: later },
    ])
    await flush()
    const closing = lineup.close({ cancelWaiting: true })
    first.resolve()
    expect(await group.done).toEqual({
      status: 'failed',
      outcomes: [
        { status: 'succeeded', value: undefined },
        { status: 'skipped' },
        { status: 'skipped' },
      ],
    })
    await closing
    expect(later).not.toHaveBeenCalled()
  })

  it('cancels the waiting tasks of a parallel group and skips the specs it never added', async () => {
    const lineup = createLineup()
    const first = deferred()
    const later = vi.fn()
    const group = lineup.group({ id: 'g', mode: 'parallel', limit: 2 }, [
      { run: () => first.promise },
      { run: later },
      { run: later },
    ])
    await flush()
    expect(lineup.get('g:0')?.status).toBe('running')
    expect(lineup.get('g:1')?.status).toBe('queued')

    const closing = lineup.close({ cancelWaiting: true })
    first.resolve()
    const { status, outcomes } = await group.done
    expect(status).toBe('failed')
    expect(outcomes[0]).toEqual({ status: 'succeeded', value: undefined })
    expect(outcomes[1]).toMatchObject({ status: 'cancelled', started: false })
    expect(outcomes[2]).toEqual({ status: 'skipped' })
    await closing
    expect(later).not.toHaveBeenCalled()
  })

  it("stops a group at close's deadline, skipping the specs it never added", async () => {
    const lineup = createLineup()
    const later = vi.fn()
    const group = lineup.group({ id: 'g', mode: 'series' }, [
      { run: untilAborted },
      { run: later },
    ])
    await flush()
    await lineup.close({ abortAfterMs: 0 })
    const { status, outcomes } = await group.done
    expect(status).toBe('failed')
    expect(outcomes[0]).toMatchObject({ status: 'cancelled', started: true })
    expect(outcomes[1]).toEqual({ status: 'skipped' })
    expect(lineup.get('g:1')).toBeUndefined()
    expect(later).not.toHaveBeenCalled()
  })
})

describe('groups and retries', () => {
  it("sees only a task's final outcome, so a task that fails and then succeeds doesn't stop the group", async () => {
    const lineup = createLineup()
    let calls = 0
    const group = lineup.group({ mode: 'series', onFailure: 'stop' }, [
      {
        retry: { retries: 1, delayMs: 0 },
        run: () => {
          calls++
          if (calls === 1) throw new Error('first attempt')
          return 'retried'
        },
      },
      { run: () => 'second' },
    ])
    expect(await group.done).toEqual({
      status: 'succeeded',
      outcomes: [
        { status: 'succeeded', value: 'retried' },
        { status: 'succeeded', value: 'second' },
      ],
    })
    expect(calls).toBe(2)
  })

  it("stops an 'onFailure: stop' group only once a task's retries run out", async () => {
    const lineup = createLineup()
    const error = new Error('every attempt')
    const run = vi.fn((): never => {
      throw error
    })
    const group = lineup.group({ mode: 'series', onFailure: 'stop' }, [
      { retry: { retries: 2, delayMs: 0 }, run },
      { run: () => 'never' },
    ])
    expect(await group.done).toEqual({
      status: 'failed',
      outcomes: [{ status: 'failed', error }, { status: 'skipped' }],
    })
    expect(run).toHaveBeenCalledTimes(3)
  })
})
