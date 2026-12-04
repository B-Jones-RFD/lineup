import { describe, expectTypeOf, it } from 'vitest'
import { backoff } from '../src/index.js'
import type { BackoffOptions, RetryPolicy } from '../src/index.js'

describe('backoff', () => {
  it('takes optional options and returns a delay function of the attempt', () => {
    expectTypeOf(backoff).toEqualTypeOf<
      (options?: BackoffOptions) => (attempt: number) => number
    >()
    expectTypeOf(backoff()).toEqualTypeOf<(attempt: number) => number>()
  })

  it('makes a delay a retry policy accepts', () => {
    expectTypeOf(backoff()).toExtend<
      Exclude<RetryPolicy['delayMs'], undefined>
    >()
    const policy: RetryPolicy = { retries: 3, delayMs: backoff({ maxMs: 5 }) }
    expectTypeOf(policy).toEqualTypeOf<RetryPolicy>()
  })

  it('types each option, all optional', () => {
    expectTypeOf<BackoffOptions>().toEqualTypeOf<{
      readonly initialMs?: number
      readonly factor?: number
      readonly maxMs?: number
      readonly jitter?: boolean
    }>()
    // @ts-expect-error jitter is a boolean
    backoff({ jitter: 'full' })
  })
})
