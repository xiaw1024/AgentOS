export class SlidingWindowRateLimiter {
  readonly #limit: number
  readonly #windowMs: number
  readonly #timestamps: number[] = []

  constructor(limit: number, windowMs: number) {
    this.#limit = Math.max(1, Math.trunc(limit))
    this.#windowMs = Math.max(1, Math.trunc(windowMs))
  }

  allow(timestamp = Date.now()): boolean {
    const threshold = timestamp - this.#windowMs
    while (
      this.#timestamps.length > 0 &&
      (this.#timestamps[0] ?? timestamp) <= threshold
    ) {
      this.#timestamps.shift()
    }
    if (this.#timestamps.length >= this.#limit) return false
    this.#timestamps.push(timestamp)
    return true
  }
}
