import { describe, expect, test } from 'bun:test'
import { SlidingWindowRateLimiter } from '../src/main/log-rate-limiter'

describe('SlidingWindowRateLimiter', () => {
  test('bounds renderer log volume and recovers after the window', () => {
    const limiter = new SlidingWindowRateLimiter(3, 1_000)

    expect(limiter.allow(1_000)).toBe(true)
    expect(limiter.allow(1_100)).toBe(true)
    expect(limiter.allow(1_200)).toBe(true)
    expect(limiter.allow(1_300)).toBe(false)
    expect(limiter.allow(2_001)).toBe(true)
  })
})
