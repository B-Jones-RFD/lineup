// Node only: a fresh import after vi.resetModules isn't isolated the same way
// in browser mode. Nothing here depends on Node itself.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { flush } from './test-utils.js'

const srcDir = decodeURIComponent(new URL('../src/', import.meta.url).pathname)

const watched = [
  'setTimeout',
  'setInterval',
  'queueMicrotask',
  'addEventListener',
] as const

/**
 * Spy on the globals that would schedule or register work, recording each
 * call made from the package's own source. Vitest's module loader may call
 * them too while importing, so calls are told apart by their stack.
 */
function watchGlobals(): string[] {
  const fromSrc: string[] = []
  const target = globalThis as unknown as Record<
    string,
    (...args: unknown[]) => unknown
  >
  for (const name of watched) {
    // addEventListener exists in browsers, not on Node's globalThis.
    if (typeof target[name] !== 'function') continue
    const original = target[name]
    vi.spyOn(target, name).mockImplementation(function (
      this: unknown,
      ...args: unknown[]
    ) {
      if ((new Error().stack ?? '').includes(srcDir)) fromSrc.push(name)
      return original.apply(this, args)
    })
  }
  return fromSrc
}

const descriptors = () =>
  Object.fromEntries(
    (['AbortController', 'queueMicrotask', 'Promise'] as const).map((name) => [
      name,
      Object.getOwnPropertyDescriptor(globalThis, name),
    ])
  )

afterEach(() => {
  vi.restoreAllMocks()
})

describe('importing the package', () => {
  it('schedules nothing, registers nothing and changes no globals', async () => {
    const names = Object.getOwnPropertyNames(globalThis).sort()
    const before = descriptors()
    const fromSrc = watchGlobals()

    vi.resetModules()
    const lineup = await import('../src/index.js')

    expect(fromSrc).toEqual([])
    expect(Object.getOwnPropertyNames(globalThis).sort()).toEqual(names)
    vi.restoreAllMocks()
    expect(descriptors()).toEqual(before)
    expect(Object.keys(lineup)).toEqual(['backoff', 'createLineup'])
  })

  it('schedules nothing when a lineup is created, only when a task is added', async () => {
    vi.resetModules()
    const { createLineup } = await import('../src/index.js')
    const fromSrc = watchGlobals()

    const lineup = createLineup()
    expect(fromSrc).toEqual([])

    // The spies do see the package's own calls, so the checks above can fail.
    await lineup.add({ run: () => undefined }).done
    await flush()
    expect(fromSrc).toContain('queueMicrotask')
  })

  it('starts no timer for retry or timeout options, only for an attempt with a timeout', async () => {
    vi.resetModules()
    const { backoff, createLineup } = await import('../src/index.js')
    const fromSrc = watchGlobals()

    const lineup = createLineup({
      retry: { retries: 2, delayMs: backoff() },
      timeoutMs: 1000,
    })
    expect(fromSrc).toEqual([])

    // The spies see the package's own timer, so the check above can fail.
    const handle = lineup.add({ run: () => undefined })
    await handle.done
    expect(fromSrc).toContain('setTimeout')
  })
})
