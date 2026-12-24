/*
 * @adonisjs/prisma
 *
 * (c) AdonisJS
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import string from '@adonisjs/core/helpers/string'
import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import { LimiterResponse, errors } from '@adonisjs/limiter'
import type { LimiterStoreContract } from '@adonisjs/limiter/types'

import debug from '../../src/debug.ts'
import { createLimiterClient } from './clients/main.ts'
import type { BaseLimiterClient } from './clients/base.ts'
import type { PrismaLimiterStoreConfig, RateLimitRecord } from './types.ts'

const CLEAR_EXPIRED_INTERVAL_MS = 300_000
const CLEAR_EXPIRED_OLDER_THAN_MS = 3_600_000

/**
 * Database-backed `@adonisjs/limiter` store powered by Prisma 8 SQL clients.
 * Delegates dialect-specific SQL operations to a `BaseLimiterClient` implementation.
 */
export class PrismaLimiterStore implements LimiterStoreContract {
  readonly #client: BaseLimiterClient
  readonly #keyPrefix: string
  readonly #requests: number
  readonly #duration: number
  readonly #blockDuration: number
  readonly #inMemoryBlockOnConsumed: number
  readonly #inMemoryBlockDuration: number
  readonly #execEvenly: boolean
  readonly #inMemoryBlockedKeys = new Map<string, number>()
  #clearExpiredTimeoutId?: ReturnType<typeof setTimeout>

  get name() {
    return 'database'
  }

  get requests() {
    return this.#requests
  }

  get duration() {
    return this.#duration
  }

  get blockDuration() {
    return this.#blockDuration
  }

  constructor(config: PrismaLimiterStoreConfig<any>) {
    this.#client = createLimiterClient(config.db, config.model)
    this.#keyPrefix = config.keyPrefix ?? 'rlflx'
    this.#requests = config.requests
    this.#duration = string.seconds.parse(config.duration)
    this.#blockDuration = config.blockDuration ? string.seconds.parse(config.blockDuration) : 0
    this.#inMemoryBlockOnConsumed = config.inMemoryBlockOnConsumed
      ? Math.trunc(config.inMemoryBlockOnConsumed)
      : 0
    this.#inMemoryBlockDuration = config.inMemoryBlockDuration
      ? string.seconds.parse(config.inMemoryBlockDuration)
      : 0
    this.#execEvenly = config.execEvenly === true

    if (this.#inMemoryBlockOnConsumed > 0 && this.#requests > this.#inMemoryBlockOnConsumed) {
      throw new InvalidArgumentsException(
        'inMemoryBlockOnConsumed option must be greater or equal "requests" option'
      )
    }

    if (this.#inMemoryBlockDuration > 0 && this.#inMemoryBlockOnConsumed === 0) {
      throw new InvalidArgumentsException('inMemoryBlockOnConsumed option must be set up')
    }

    debug('creating prisma limiter store for %s (%s)', this.#client.tableRef, this.#client.target)

    if (config.clearExpiredByTimeout ?? true) {
      this.#scheduleExpiredCleanup()
    }
  }

  /**
   * Prefixes a rate limit key with `keyPrefix` when configured
   */
  protected getKey(key: string | number): string {
    return this.#keyPrefix.length > 0 ? `${this.#keyPrefix}:${key}` : String(key)
  }

  /**
   * Builds a `LimiterResponse` from consumed points and remaining window milliseconds
   */
  protected makeLimiterResponse(consumed: number, msBeforeNext: number): LimiterResponse {
    const remaining = Math.max(this.#requests - consumed, 0)
    const availableIn = msBeforeNext > 0 ? Math.ceil(msBeforeNext / 1000) : 0

    return new LimiterResponse({
      limit: this.#requests,
      remaining,
      consumed,
      availableIn,
    })
  }

  /**
   * Computes remaining milliseconds before reset from a stored record
   */
  #msBeforeNext(record: RateLimitRecord): number {
    return record.expire !== null ? Math.max(Number(record.expire) - Date.now(), 0) : -1
  }

  /**
   * Returns remaining milliseconds if a key is blocked in memory, or `0` otherwise
   */
  #getInMemoryBlockMsBeforeExpire(rlKey: string): number {
    if (this.#inMemoryBlockOnConsumed <= 0) {
      return 0
    }

    const expireAt = this.#inMemoryBlockedKeys.get(rlKey)
    if (expireAt === undefined) {
      return 0
    }

    const remaining = expireAt - Date.now()
    if (remaining <= 0) {
      this.#inMemoryBlockedKeys.delete(rlKey)
      return 0
    }

    return remaining
  }

  /**
   * Records an in-memory block expiry for a key
   */
  #addInMemoryBlockMs(rlKey: string, msDuration: number): void {
    if (msDuration > 0) {
      this.#inMemoryBlockedKeys.set(rlKey, Date.now() + msDuration)
    }
  }

  /**
   * Schedules periodic background cleanup of keys expired over 1 hour ago
   */
  #scheduleExpiredCleanup(): void {
    if (this.#clearExpiredTimeoutId) {
      clearTimeout(this.#clearExpiredTimeoutId)
    }

    this.#clearExpiredTimeoutId = setTimeout(() => {
      this.clearExpired()
        .catch(() => {})
        .finally(() => {
          this.#scheduleExpiredCleanup()
        })
    }, CLEAR_EXPIRED_INTERVAL_MS)
    this.#clearExpiredTimeoutId.unref()
  }

  /**
   * Consumes requests for the given key. Throws `E_TOO_MANY_REQUESTS` when
   * all requests have been consumed or the key is blocked.
   */
  async consume(key: string | number, amount?: number): Promise<LimiterResponse> {
    const consumeAmount = amount !== undefined && amount > 0 ? amount : 1
    const rlKey = this.getKey(key)

    const blockedMs = this.#getInMemoryBlockMsBeforeExpire(rlKey)
    if (blockedMs > 0) {
      debug('key %s blocked in memory for %dms', rlKey, blockedMs)
      throw new errors.E_TOO_MANY_REQUESTS(
        new LimiterResponse({
          limit: this.#requests,
          remaining: 0,
          consumed: 0,
          availableIn: Math.ceil(blockedMs / 1000),
        })
      )
    }

    const row = await this.#client.upsert(rlKey, consumeAmount, this.#duration * 1000, false)
    const consumed = row.points
    const isFirstInDuration = consumed === consumeAmount
    let msBeforeNext = this.#msBeforeNext(row)

    if (
      this.#inMemoryBlockOnConsumed > 0 &&
      !(this.#inMemoryBlockDuration > 0) &&
      consumed >= this.#inMemoryBlockOnConsumed
    ) {
      this.#addInMemoryBlockMs(rlKey, msBeforeNext)
      const response = this.makeLimiterResponse(consumed, msBeforeNext)
      if (consumed > this.#requests) {
        throw new errors.E_TOO_MANY_REQUESTS(response)
      }
      return response
    }

    if (consumed > this.#requests) {
      if (this.#blockDuration > 0 && consumed <= this.#requests + consumeAmount) {
        msBeforeNext = this.#blockDuration * 1000
        await this.#client.upsert(rlKey, consumed, msBeforeNext, true)
      }

      if (this.#inMemoryBlockOnConsumed > 0 && consumed >= this.#inMemoryBlockOnConsumed) {
        msBeforeNext = this.#inMemoryBlockDuration * 1000
        this.#addInMemoryBlockMs(rlKey, msBeforeNext)
      }

      debug('rate limit exceeded for key %s (consumed: %d)', rlKey, consumed)
      throw new errors.E_TOO_MANY_REQUESTS(this.makeLimiterResponse(consumed, msBeforeNext))
    }

    const response = this.makeLimiterResponse(consumed, msBeforeNext)

    if (this.#execEvenly && msBeforeNext > 0 && !isFirstInDuration) {
      const minDelayMs =
        this.#requests > 0 ? Math.ceil((this.#duration * 1000) / this.#requests) : 0
      let delay = Math.ceil(msBeforeNext / (response.remaining + 2))
      if (delay < minDelayMs) {
        delay = consumed * minDelayMs
      }
      await new Promise((resolve) => setTimeout(resolve, delay))
    }

    debug('consumed %d request(s) for key %s', consumeAmount, rlKey)
    return response
  }

  /**
   * Increments the consumed request count without throwing when the limit is reached
   */
  async increment(key: string | number, amount: number = 1): Promise<LimiterResponse> {
    const incrementAmount = amount > 0 ? amount : 1
    const rlKey = this.getKey(key)
    const row = await this.#client.upsert(rlKey, incrementAmount, this.#duration * 1000, false)
    debug('incremented key %s by %d', rlKey, incrementAmount)
    return this.makeLimiterResponse(row.points, this.#msBeforeNext(row))
  }

  /**
   * Decrements the consumed request count without dropping below zero
   */
  async decrement(key: string | number, amount: number = 1): Promise<LimiterResponse> {
    const existing = await this.get(key)
    if (!existing) {
      return this.set(key, 0, this.#duration)
    }

    let decrementAmount = amount > 0 ? amount : 1
    if (existing.consumed <= 0) {
      return existing
    }

    if (decrementAmount > existing.consumed) {
      decrementAmount = existing.consumed
    }

    const rlKey = this.getKey(key)
    const row = await this.#client.upsert(rlKey, -decrementAmount, this.#duration * 1000, false)
    debug('decremented key %s by %d', rlKey, decrementAmount)
    return this.makeLimiterResponse(row.points, this.#msBeforeNext(row))
  }

  /**
   * Blocks the given key for the specified duration
   */
  async block(key: string | number, duration: string | number): Promise<LimiterResponse> {
    const rlKey = this.getKey(key)
    const msDuration = string.seconds.parse(duration) * 1000
    const consumed = this.#requests + 1

    await this.#client.upsert(rlKey, consumed, msDuration, true)
    debug('blocked key %s for %dms', rlKey, msDuration)
    return this.makeLimiterResponse(consumed, msDuration)
  }

  /**
   * Manually sets the consumed request count and optional duration for a key
   */
  async set(
    key: string | number,
    requests: number,
    duration?: string | number
  ): Promise<LimiterResponse> {
    const rlKey = this.getKey(key)
    const secDuration = duration !== undefined ? string.seconds.parse(duration) : this.#duration
    const msDuration = (secDuration >= 0 ? secDuration : this.#duration) * 1000

    await this.#client.upsert(rlKey, requests, msDuration, true)
    debug('set key %s to %d requests for %dms', rlKey, requests, msDuration)
    return this.makeLimiterResponse(requests, msDuration)
  }

  /**
   * Deletes the given key from both the database and in-memory block cache
   */
  async delete(key: string | number): Promise<boolean> {
    const rlKey = this.getKey(key)
    debug('deleting key %s', rlKey)
    const deleted = await this.#client.delete(rlKey)
    this.#inMemoryBlockedKeys.delete(rlKey)
    return deleted
  }

  /**
   * Clears all keys blocked within process memory
   */
  deleteInMemoryBlockedKeys(): void {
    this.#inMemoryBlockedKeys.clear()
  }

  /**
   * Retrieves the current rate limit state for a key, or `null` if missing or expired
   */
  async get(key: string | number): Promise<LimiterResponse | null> {
    const rlKey = this.getKey(key)
    const row = await this.#client.get(rlKey)
    debug('fetched key %s: %O', rlKey, row)

    if (!row) {
      return null
    }

    return this.makeLimiterResponse(row.points, this.#msBeforeNext(row))
  }

  /**
   * Deletes all rows expired before `before` (defaults to 1 hour ago)
   */
  clearExpired(before: number = Date.now() - CLEAR_EXPIRED_OLDER_THAN_MS): Promise<number> {
    return this.#client.clearExpired(before)
  }

  /**
   * Clears all rate limit rows from the table and resets in-memory blocked keys
   */
  async clear(): Promise<void> {
    debug('clearing rate limit table %s', this.#client.tableRef)
    this.deleteInMemoryBlockedKeys()
    await this.#client.clear()
  }
}
