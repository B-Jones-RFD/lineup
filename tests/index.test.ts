import { describe, expect, it } from 'vitest'
import * as lineup from '../src/index.js'

describe('public export surface', () => {
  it('exports backoff and createLineup and nothing else at runtime', () => {
    expect(Object.keys(lineup)).toEqual(['backoff', 'createLineup'])
  })
})
