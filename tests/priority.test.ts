import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createLineup } from '../src/index.js'
import type { Lineup } from '../src/index.js'
import { deferred, record, tick } from './test-utils.js'

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

/** Starts a task that holds the lineup's only slot until `release` is called. */
const block = async (lineup: Lineup<unknown, undefined>) => {
  const gate = deferred()
  lineup.add({ id: 'blocker', run: () => gate.promise })
  await tick()
  return { release: gate.resolve }
}

const startOrder = (log: string[]) =>
  log
    .filter((line) => line.startsWith('started:') && line !== 'started:blocker')
    .map((line) => line.slice('started:'.length))

describe('priority', () => {
  it('starts a higher priority before a lower one', async () => {
    const lineup = createLineup()
    const { log } = record(lineup)
    const { release } = await block(lineup)
    lineup.add({ id: 'low', priority: 0, run: () => undefined })
    lineup.add({ id: 'high', priority: 5, run: () => undefined })
    lineup.add({ id: 'mid', priority: 2, run: () => undefined })
    release()
    await tick()
    expect(startOrder(log)).toEqual(['high', 'mid', 'low'])
  })

  it('starts equal priorities in the order they were added', async () => {
    const lineup = createLineup()
    const { log } = record(lineup)
    const { release } = await block(lineup)
    for (const id of ['a', 'b', 'c']) {
      lineup.add({ id, priority: 1, run: () => undefined })
    }
    lineup.add({ id: 'plain', run: () => undefined })
    lineup.add({ id: 'd', priority: 1, run: () => undefined })
    release()
    await tick()
    expect(startOrder(log)).toEqual(['a', 'b', 'c', 'd', 'plain'])
  })

  it('puts a negative priority behind tasks with the default', async () => {
    const lineup = createLineup()
    const { log } = record(lineup)
    const { release } = await block(lineup)
    lineup.add({ id: 'later', priority: -1, run: () => undefined })
    lineup.add({ id: 'plain', run: () => undefined })
    release()
    await tick()
    expect(startOrder(log)).toEqual(['plain', 'later'])
  })

  it("shows the order in each waiting task's position", async () => {
    const lineup = createLineup()
    await block(lineup)
    lineup.add({ id: 'low', run: () => undefined })
    lineup.add({ id: 'high', priority: 5, run: () => undefined })
    lineup.add({ id: 'mid', priority: 2, run: () => undefined })
    expect(
      lineup
        .snapshot()
        .filter((task) => task.status === 'queued')
        .map(({ id, position }) => [id, position])
    ).toEqual([
      ['high', 1],
      ['mid', 2],
      ['low', 3],
    ])
  })
})

describe('priority with keys and pauses', () => {
  it('passes over a high-priority task whose key is busy', async () => {
    const lineup = createLineup({ concurrency: 2 })
    const gate = deferred()
    lineup.add({ id: 'holder', key: 'k', run: () => gate.promise })
    await tick()
    lineup.add({ id: 'low', run: () => deferred().promise })
    lineup.add({ id: 'high', key: 'k', priority: 10, run: () => undefined })
    await tick()
    expect(lineup.get('high')?.status).toBe('queued')
    expect(lineup.get('low')?.status).toBe('running')

    gate.resolve()
    await tick()
    expect(lineup.get('high')?.status).toBe('succeeded')
  })

  it('passes over a high-priority task whose key is paused', async () => {
    const lineup = createLineup()
    lineup.pause('k')
    lineup.add({ id: 'high', key: 'k', priority: 10, run: () => undefined })
    lineup.add({ id: 'low', run: () => undefined })
    await tick()
    expect(lineup.get('high')?.status).toBe('queued')
    expect(lineup.get('low')?.status).toBe('succeeded')
  })

  it('starts a due retry ahead of waiting tasks, whatever their priority', async () => {
    const lineup = createLineup()
    const { log } = record(lineup)
    let calls = 0
    lineup.add({
      id: 'retried',
      retry: { retries: 1, delayMs: 100 },
      run: () => {
        calls++
        if (calls === 1) throw new Error('first attempt')
      },
    })
    await tick()
    const { release } = await block(lineup)
    lineup.add({ id: 'urgent', priority: 100, run: () => undefined })
    await tick(100)
    release()
    await tick()
    expect(startOrder(log)).toEqual(['retried', 'retried', 'urgent'])
  })
})

describe('priority in groups', () => {
  it('lets each spec of a group carry its own priority', async () => {
    const lineup = createLineup()
    const { log } = record(lineup)
    const { release } = await block(lineup)
    lineup.add({ id: 'single', priority: 3, run: () => undefined })
    const group = lineup.group({ id: 'g', mode: 'parallel' }, [
      { run: () => undefined },
      { priority: 5, run: () => undefined },
    ])
    release()
    await group.done
    expect(startOrder(log)).toEqual(['g:1', 'single', 'g:0'])
  })
})

describe('invalid priorities', () => {
  const values: unknown[] = [NaN, Infinity, -Infinity, '1', null]
  const message = (value: unknown) =>
    `priority must be a finite number; got ${
      typeof value === 'string' ? JSON.stringify(value) : String(value)
    }`

  it.each(values)('add throws a TypeError for %s, adding nothing', (value) => {
    const lineup = createLineup()
    expect(() =>
      lineup.add({ id: 't', priority: value as number, run: () => 1 })
    ).toThrow(new TypeError(message(value)))
    expect(lineup.get('t')).toBeUndefined()
  })

  it('makes group check every spec before adding any', () => {
    const lineup = createLineup()
    expect(() =>
      lineup.group({ id: 'g', mode: 'parallel' }, [
        { run: () => 1 },
        { priority: NaN, run: () => 2 },
      ])
    ).toThrow(new TypeError(message(NaN)))
    expect(lineup.get('g:0')).toBeUndefined()
  })

  it('accepts negative and fractional priorities', () => {
    const lineup = createLineup()
    expect(() => lineup.add({ priority: -2.5, run: () => 1 })).not.toThrow()
  })
})
