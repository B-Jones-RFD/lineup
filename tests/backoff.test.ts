import * as fc from 'fast-check'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { backoff } from '../src/index.js'
import type { BackoffOptions } from '../src/index.js'

afterEach(() => {
  vi.restoreAllMocks()
})

const attempts = (delay: (attempt: number) => number, count: number) =>
  Array.from({ length: count }, (_, i) => delay(i + 1))

describe('backoff without jitter', () => {
  it('grows by factor from initialMs and stops at maxMs', () => {
    const delay = backoff({
      initialMs: 100,
      factor: 3,
      maxMs: 1000,
      jitter: false,
    })
    expect(attempts(delay, 6)).toEqual([100, 300, 900, 1000, 1000, 1000])
  })

  it('starts at 1 s, doubles and stops at 30 s by default', () => {
    expect(attempts(backoff({ jitter: false }), 7)).toEqual([
      1000, 2000, 4000, 8000, 16000, 30000, 30000,
    ])
  })

  it('stays at initialMs with a factor of 1', () => {
    expect(
      attempts(backoff({ initialMs: 250, factor: 1, jitter: false }), 4)
    ).toEqual([250, 250, 250, 250])
  })

  it('lets the cap win when maxMs is below initialMs', () => {
    expect(
      attempts(backoff({ initialMs: 500, maxMs: 200, jitter: false }), 3)
    ).toEqual([200, 200, 200])
  })

  it.each([0, -3, 0.5, NaN])('treats attempt %s as 1', (attempt) => {
    expect(backoff({ initialMs: 100, jitter: false })(attempt)).toBe(100)
  })

  it('gives 0 for every attempt when initialMs is 0, however large the attempt', () => {
    const delay = backoff({ initialMs: 0, maxMs: Infinity, jitter: false })
    expect(delay(1)).toBe(0)
    expect(delay(5000)).toBe(0)
  })

  it('grows to Infinity without a cap', () => {
    expect(backoff({ maxMs: Infinity, jitter: false })(5000)).toBe(Infinity)
  })
})

describe('backoff with jitter', () => {
  it('jitters by default', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5)
    expect(backoff()(1)).toBe(500)
    expect(backoff()(3)).toBe(2000)
  })

  it('gives 0 when Math.random gives 0', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0)
    expect(backoff({ initialMs: 100 })(4)).toBe(0)
  })

  it('stays below the capped value when Math.random gives just below 1', () => {
    vi.spyOn(Math, 'random').mockReturnValue(1 - Number.EPSILON)
    const delay = backoff({ initialMs: 100, maxMs: 1000 })(10)
    expect(delay).toBeLessThan(1000)
    expect(delay).toBeCloseTo(1000)
  })

  it('returns Infinity, not NaN, when the uncapped growth overflows', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0)
    expect(backoff({ maxMs: Infinity })(5000)).toBe(Infinity)
  })
})

describe('backoff properties', () => {
  const options = fc.record({
    initialMs: fc.double({ min: 0, max: 1e6, noNaN: true }),
    factor: fc.double({ min: 1, max: 10, noNaN: true }),
    maxMs: fc.oneof(
      fc.double({ min: 0, max: 1e7, noNaN: true }),
      fc.constant(Infinity)
    ),
    jitter: fc.boolean(),
  })
  const attempt = fc.integer({ min: 1, max: 100 })

  it('gives a delay between 0 and the capped exponential value', async () => {
    await fc.assert(
      fc.property(options, attempt, (opts, n) => {
        const bound = Math.min(
          opts.maxMs,
          opts.initialMs * opts.factor ** (n - 1)
        )
        const delay = backoff(opts)(n)
        expect(delay).toBeGreaterThanOrEqual(0)
        expect(delay).toBeLessThanOrEqual(bound)
      })
    )
  })

  it('never shrinks as the attempt grows, without jitter', async () => {
    await fc.assert(
      fc.property(options, attempt, attempt, (opts, a, b) => {
        const delay = backoff({ ...opts, jitter: false })
        const [low, high] = a <= b ? [a, b] : [b, a]
        expect(delay(low)).toBeLessThanOrEqual(delay(high))
      })
    )
  })
})

describe('backoff options', () => {
  it.each([
    ['initialMs', -1, 'a non-negative finite number'],
    ['initialMs', NaN, 'a non-negative finite number'],
    ['initialMs', Infinity, 'a non-negative finite number'],
    ['initialMs', '1', 'a non-negative finite number'],
    ['initialMs', null, 'a non-negative finite number'],
    ['factor', 0.5, 'a finite number of at least 1'],
    ['factor', 0, 'a finite number of at least 1'],
    ['factor', NaN, 'a finite number of at least 1'],
    ['factor', Infinity, 'a finite number of at least 1'],
    ['factor', '2', 'a finite number of at least 1'],
    ['factor', null, 'a finite number of at least 1'],
    ['maxMs', -1, 'a non-negative number or Infinity'],
    ['maxMs', NaN, 'a non-negative number or Infinity'],
    ['maxMs', -Infinity, 'a non-negative number or Infinity'],
    ['maxMs', '1', 'a non-negative number or Infinity'],
    ['maxMs', null, 'a non-negative number or Infinity'],
    ['jitter', 'yes', 'a boolean'],
    ['jitter', 1, 'a boolean'],
    ['jitter', null, 'a boolean'],
  ])('throws a TypeError for %s %s', (name, value, expected) => {
    const options = { [name]: value } as unknown as BackoffOptions
    expect(() => backoff(options)).toThrow(
      new TypeError(
        `${name} must be ${expected}; got ${
          typeof value === 'string' ? JSON.stringify(value) : String(value)
        }`
      )
    )
  })

  it('accepts no options, and the edges of each range', () => {
    expect(() => backoff()).not.toThrow()
    expect(() =>
      backoff({ initialMs: 0, factor: 1, maxMs: 0, jitter: false })
    ).not.toThrow()
    expect(() => backoff({ maxMs: Infinity })).not.toThrow()
  })
})
