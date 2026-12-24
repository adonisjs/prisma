/*
 * @adonisjs/prisma
 *
 * (c) AdonisJS
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import string from '@adonisjs/core/helpers/string'
import { InvalidArgumentsException, RuntimeException } from '@adonisjs/core/exceptions'
import { LimiterResponse, errors } from '@adonisjs/limiter'
import type { LimiterStoreContract } from '@adonisjs/limiter/types'

import debug from '../../src/debug.ts'
import { isObject } from '../../src/helpers.ts'
import type {
  PrismaContractLike,
  PrismaSqlClientLike,
  PrismaSqlQueryClientLike,
  PrismaSqlTarget,
} from '../../src/types.ts'
import type { PrismaLimiterStoreConfig, RateLimitCollection } from './types.ts'

const SUPPORTED_TARGETS: readonly PrismaSqlTarget[] = ['postgres', 'sqlite', 'mysql', 'mariadb']
const CLEAR_EXPIRED_INTERVAL_MS = 300_000
const CLEAR_EXPIRED_OLDER_THAN_MS = 3_600_000

const activeCleanupTimers = new WeakMap<object, Set<string>>()

type RateLimitTableMetadata = {
  target: PrismaSqlTarget
  tableRef: string
  keyColumn: string
  pointsColumn: string
  expireColumn: string
  pointsCodec: string
  expireCodec: string
}

type RateLimitRawRow = {
  points: number
  expire: bigint | null
}

/**
 * Quotes a SQL identifier safely for the active dialect
 */
function quoteIdentifier(identifier: string, target: PrismaSqlTarget): string {
  if (target === 'mysql' || target === 'mariadb') {
    return `\`${identifier.replaceAll('`', '``')}\``
  }
  return `"${identifier.replaceAll('"', '""')}"`
}

/**
 * Builds a `TemplateStringsArray` for `db.raw.sql` from static SQL fragments
 */
function createTemplateStrings(parts: readonly string[]): TemplateStringsArray {
  return Object.assign([...parts], { raw: [...parts] }) as unknown as TemplateStringsArray
}

/**
 * Reads a single row from a Prisma 8 `db.query(plan)` async iterable
 */
async function readFirstRow<Row>(iterable: AsyncIterable<Row>): Promise<Row | null> {
  for await (const row of iterable) {
    return row
  }
  return null
}

/**
 * Resolves table, namespace, column names (including `@map`/`@@map`), and codecs
 * directly from the Prisma 8 model collection and contract metadata.
 */
function resolveRateLimitTable(
  model: RateLimitCollection,
  db: PrismaSqlClientLike<any>
): RateLimitTableMetadata {
  if (!isObject(model)) {
    throw new RuntimeException(
      'Invalid Prisma rate limit model. Pass a Prisma 8 ORM model collection (e.g. db.orm.public.RateLimit).'
    )
  }

  const collection = model as Record<string, any>
  const contract = (collection.contract ?? db.contract) as PrismaContractLike | undefined
  const target = contract?.target as PrismaSqlTarget | undefined

  if (!target || !SUPPORTED_TARGETS.includes(target)) {
    throw new RuntimeException(
      `Unsupported Prisma target "${target ?? 'unknown'}". The Prisma limiter store only supports PostgreSQL, MySQL, MariaDB, and SQLite.`
    )
  }

  const tableName = collection.tableName as string | undefined
  const modelName = collection.modelName as string | undefined
  const namespaceId = collection.namespaceId as string | undefined

  if (!tableName) {
    throw new RuntimeException(
      'Unable to resolve table name from the Prisma rate limit model collection.'
    )
  }

  const domainNamespaces = contract?.domain?.namespaces
  const domainModel =
    (namespaceId !== undefined && modelName !== undefined
      ? domainNamespaces?.[namespaceId]?.models?.[modelName]
      : undefined) ??
    (modelName !== undefined
      ? Object.values(domainNamespaces ?? {})
          .map((ns) => ns?.models?.[modelName])
          .find(Boolean)
      : undefined)

  const keyRaw = domainModel?.storage?.fields?.key?.column ?? 'key'
  const pointsRaw = domainModel?.storage?.fields?.points?.column ?? 'points'
  const expireRaw = domainModel?.storage?.fields?.expire?.column ?? 'expire'

  const storageNamespaces = contract?.storage?.namespaces
  const storageTable =
    (namespaceId !== undefined
      ? storageNamespaces?.[namespaceId]?.entries?.table?.[tableName]
      : undefined) ??
    Object.values(storageNamespaces ?? {})
      .map((ns) => ns?.entries?.table?.[tableName])
      .find(Boolean)

  const pointsCodec = storageTable?.columns?.[pointsRaw]?.codecId
  const expireCodec = storageTable?.columns?.[expireRaw]?.codecId

  if (!pointsCodec || !expireCodec) {
    throw new RuntimeException(
      `Unable to resolve "points" and "expire" column codecs for Prisma table "${tableName}". Ensure the model defines "key", "points", and "expire" fields.`
    )
  }

  const quotedTable = quoteIdentifier(tableName, target)
  const tableRef =
    target === 'postgres' && namespaceId && namespaceId !== 'unbound'
      ? `${quoteIdentifier(namespaceId, target)}.${quotedTable}`
      : quotedTable

  return {
    target,
    tableRef,
    keyColumn: quoteIdentifier(keyRaw, target),
    pointsColumn: quoteIdentifier(pointsRaw, target),
    expireColumn: quoteIdentifier(expireRaw, target),
    pointsCodec,
    expireCodec,
  }
}

/**
 * Database-backed `@adonisjs/limiter` store powered by Prisma 8 SQL clients.
 * Supports PostgreSQL, MySQL, MariaDB, and SQLite using atomic SQL upserts.
 */
export class PrismaLimiterStore implements LimiterStoreContract {
  readonly #db: PrismaSqlClientLike<any>
  readonly #table: RateLimitTableMetadata
  readonly #keyPrefix: string
  readonly #requests: number
  readonly #duration: number
  readonly #blockDuration: number
  readonly #inMemoryBlockOnConsumed: number
  readonly #inMemoryBlockDuration: number
  readonly #execEvenly: boolean
  readonly #inMemoryBlockedKeys = new Map<string, number>()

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
    this.#db = config.db
    this.#table = resolveRateLimitTable(config.model, config.db)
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

    debug('creating prisma limiter store for %s (%s)', this.#table.tableRef, this.#table.target)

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
   * Schedules periodic background cleanup of keys expired over 1 hour ago.
   * Deduplicated per `(db, tableRef)` so multiple limiters sharing a table
   * only maintain one timer.
   */
  #scheduleExpiredCleanup(): void {
    let tables = activeCleanupTimers.get(this.#db)
    if (!tables) {
      tables = new Set()
      activeCleanupTimers.set(this.#db, tables)
    }

    if (tables.has(this.#table.tableRef)) {
      return
    }
    tables.add(this.#table.tableRef)

    const tick = () => {
      const timer = setTimeout(() => {
        this.clearExpired()
          .catch(() => {})
          .finally(() => {
            tick()
          })
      }, CLEAR_EXPIRED_INTERVAL_MS)
      timer.unref()
    }

    tick()
  }

  /**
   * Returns the row codec spec for decoding `points` and `expire`
   */
  #rowSpec() {
    return {
      points: this.#table.pointsCodec,
      expire: { codecId: this.#table.expireCodec, nullable: true },
    }
  }

  /**
   * Atomically inserts or updates a rate limit row and returns its updated
   * `points` and `expire` values.
   */
  protected async upsertRecord(
    rlKey: string,
    points: number,
    msDuration: number,
    forceExpire: boolean
  ): Promise<RateLimitRawRow> {
    const now = BigInt(Date.now())
    const newExpire = msDuration > 0 ? now + BigInt(msDuration) : null
    const { target, tableRef, keyColumn, pointsColumn, expireColumn } = this.#table
    const returningAlias = `${pointsColumn} AS ${quoteIdentifier('points', target)}, ${expireColumn} AS ${quoteIdentifier('expire', target)}`

    if (target === 'postgres') {
      const plan = forceExpire
        ? newExpire !== null
          ? this.#db.raw
              .sql(
                createTemplateStrings([
                  `INSERT INTO ${tableRef} (${keyColumn}, ${pointsColumn}, ${expireColumn}) VALUES (`,
                  `, `,
                  `, `,
                  `) ON CONFLICT (${keyColumn}) DO UPDATE SET ${pointsColumn} = `,
                  `, ${expireColumn} = `,
                  ` RETURNING ${returningAlias}`,
                ]),
                rlKey,
                points,
                newExpire,
                points,
                newExpire
              )
              .returnsRow(this.#rowSpec())
              .build()
          : this.#db.raw
              .sql(
                createTemplateStrings([
                  `INSERT INTO ${tableRef} (${keyColumn}, ${pointsColumn}, ${expireColumn}) VALUES (`,
                  `, `,
                  `, NULL) ON CONFLICT (${keyColumn}) DO UPDATE SET ${pointsColumn} = `,
                  `, ${expireColumn} = NULL RETURNING ${returningAlias}`,
                ]),
                rlKey,
                points,
                points
              )
              .returnsRow(this.#rowSpec())
              .build()
        : newExpire !== null
          ? this.#db.raw
              .sql(
                createTemplateStrings([
                  `INSERT INTO ${tableRef} (${keyColumn}, ${pointsColumn}, ${expireColumn}) VALUES (`,
                  `, `,
                  `, `,
                  `) ON CONFLICT (${keyColumn}) DO UPDATE SET ${pointsColumn} = CASE WHEN ${tableRef}.${expireColumn} <= `,
                  ` THEN `,
                  ` ELSE ${tableRef}.${pointsColumn} + `,
                  ` END, ${expireColumn} = CASE WHEN ${tableRef}.${expireColumn} <= `,
                  ` THEN `,
                  ` ELSE ${tableRef}.${expireColumn} END RETURNING ${returningAlias}`,
                ]),
                rlKey,
                points,
                newExpire,
                now,
                points,
                points,
                now,
                newExpire
              )
              .returnsRow(this.#rowSpec())
              .build()
          : this.#db.raw
              .sql(
                createTemplateStrings([
                  `INSERT INTO ${tableRef} (${keyColumn}, ${pointsColumn}, ${expireColumn}) VALUES (`,
                  `, `,
                  `, NULL) ON CONFLICT (${keyColumn}) DO UPDATE SET ${pointsColumn} = CASE WHEN ${tableRef}.${expireColumn} <= `,
                  ` THEN `,
                  ` ELSE ${tableRef}.${pointsColumn} + `,
                  ` END, ${expireColumn} = CASE WHEN ${tableRef}.${expireColumn} <= `,
                  ` THEN NULL ELSE ${tableRef}.${expireColumn} END RETURNING ${returningAlias}`,
                ]),
                rlKey,
                points,
                now,
                points,
                points,
                now
              )
              .returnsRow(this.#rowSpec())
              .build()

      const row = await readFirstRow<RateLimitRawRow>(this.#db.query<RateLimitRawRow>(plan))
      if (!row) {
        throw new RuntimeException(`Failed to upsert rate limit key "${rlKey}"`)
      }
      return row
    }

    if (target === 'sqlite') {
      const plan = forceExpire
        ? newExpire !== null
          ? this.#db.raw
              .sql(
                createTemplateStrings([
                  `INSERT INTO ${tableRef} (${keyColumn}, ${pointsColumn}, ${expireColumn}) VALUES (`,
                  `, `,
                  `, `,
                  `) ON CONFLICT (${keyColumn}) DO UPDATE SET ${pointsColumn} = excluded.${pointsColumn}, ${expireColumn} = excluded.${expireColumn} RETURNING ${returningAlias}`,
                ]),
                rlKey,
                points,
                newExpire
              )
              .returnsRow(this.#rowSpec())
              .build()
          : this.#db.raw
              .sql(
                createTemplateStrings([
                  `INSERT INTO ${tableRef} (${keyColumn}, ${pointsColumn}, ${expireColumn}) VALUES (`,
                  `, `,
                  `, NULL) ON CONFLICT (${keyColumn}) DO UPDATE SET ${pointsColumn} = excluded.${pointsColumn}, ${expireColumn} = NULL RETURNING ${returningAlias}`,
                ]),
                rlKey,
                points
              )
              .returnsRow(this.#rowSpec())
              .build()
        : newExpire !== null
          ? this.#db.raw
              .sql(
                createTemplateStrings([
                  `INSERT INTO ${tableRef} (${keyColumn}, ${pointsColumn}, ${expireColumn}) VALUES (`,
                  `, `,
                  `, `,
                  `) ON CONFLICT (${keyColumn}) DO UPDATE SET ${pointsColumn} = CASE WHEN ${tableRef}.${expireColumn} IS NULL OR ${tableRef}.${expireColumn} > `,
                  ` THEN ${tableRef}.${pointsColumn} + excluded.${pointsColumn} ELSE excluded.${pointsColumn} END, ${expireColumn} = CASE WHEN ${tableRef}.${expireColumn} IS NULL OR ${tableRef}.${expireColumn} > `,
                  ` THEN ${tableRef}.${expireColumn} ELSE excluded.${expireColumn} END RETURNING ${returningAlias}`,
                ]),
                rlKey,
                points,
                newExpire,
                now,
                now
              )
              .returnsRow(this.#rowSpec())
              .build()
          : this.#db.raw
              .sql(
                createTemplateStrings([
                  `INSERT INTO ${tableRef} (${keyColumn}, ${pointsColumn}, ${expireColumn}) VALUES (`,
                  `, `,
                  `, NULL) ON CONFLICT (${keyColumn}) DO UPDATE SET ${pointsColumn} = CASE WHEN ${tableRef}.${expireColumn} IS NULL OR ${tableRef}.${expireColumn} > `,
                  ` THEN ${tableRef}.${pointsColumn} + excluded.${pointsColumn} ELSE excluded.${pointsColumn} END, ${expireColumn} = CASE WHEN ${tableRef}.${expireColumn} IS NULL OR ${tableRef}.${expireColumn} > `,
                  ` THEN ${tableRef}.${expireColumn} ELSE NULL END RETURNING ${returningAlias}`,
                ]),
                rlKey,
                points,
                now,
                now
              )
              .returnsRow(this.#rowSpec())
              .build()

      const row = await readFirstRow<RateLimitRawRow>(this.#db.query<RateLimitRawRow>(plan))
      if (!row) {
        throw new RuntimeException(`Failed to upsert rate limit key "${rlKey}"`)
      }
      return row
    }

    /**
     * MySQL & MariaDB: run upsert + read-back inside a transaction so concurrent
     * writers serialize on the row lock and always observe their updated state.
     */
    return this.#db.transaction(async (tx: PrismaSqlQueryClientLike<any>) => {
      const upsertPlan = forceExpire
        ? newExpire !== null
          ? tx.raw
              .sql(
                createTemplateStrings([
                  `INSERT INTO ${tableRef} (${keyColumn}, ${pointsColumn}, ${expireColumn}) VALUES (`,
                  `, `,
                  `, `,
                  `) ON DUPLICATE KEY UPDATE ${pointsColumn} = `,
                  `, ${expireColumn} = `,
                  ``,
                ]),
                rlKey,
                points,
                newExpire,
                points,
                newExpire
              )
              .affectedCount()
              .build()
          : tx.raw
              .sql(
                createTemplateStrings([
                  `INSERT INTO ${tableRef} (${keyColumn}, ${pointsColumn}, ${expireColumn}) VALUES (`,
                  `, `,
                  `, NULL) ON DUPLICATE KEY UPDATE ${pointsColumn} = `,
                  `, ${expireColumn} = NULL`,
                ]),
                rlKey,
                points,
                points
              )
              .affectedCount()
              .build()
        : newExpire !== null
          ? tx.raw
              .sql(
                createTemplateStrings([
                  `INSERT INTO ${tableRef} (${keyColumn}, ${pointsColumn}, ${expireColumn}) VALUES (`,
                  `, `,
                  `, `,
                  `) ON DUPLICATE KEY UPDATE ${pointsColumn} = IF(${expireColumn} <= `,
                  `, `,
                  `, ${pointsColumn} + `,
                  `), ${expireColumn} = IF(${expireColumn} <= `,
                  `, `,
                  `, ${expireColumn})`,
                ]),
                rlKey,
                points,
                newExpire,
                now,
                points,
                points,
                now,
                newExpire
              )
              .affectedCount()
              .build()
          : tx.raw
              .sql(
                createTemplateStrings([
                  `INSERT INTO ${tableRef} (${keyColumn}, ${pointsColumn}, ${expireColumn}) VALUES (`,
                  `, `,
                  `, NULL) ON DUPLICATE KEY UPDATE ${pointsColumn} = IF(${expireColumn} <= `,
                  `, `,
                  `, ${pointsColumn} + `,
                  `), ${expireColumn} = IF(${expireColumn} <= `,
                  `, NULL, ${expireColumn})`,
                ]),
                rlKey,
                points,
                now,
                points,
                points,
                now
              )
              .affectedCount()
              .build()

      await tx.execute(upsertPlan)

      const selectPlan = tx.raw
        .sql(
          createTemplateStrings([
            `SELECT ${returningAlias} FROM ${tableRef} WHERE ${keyColumn} = `,
            ``,
          ]),
          rlKey
        )
        .returnsRow(this.#rowSpec())
        .build()

      const row = await readFirstRow<RateLimitRawRow>(tx.query<RateLimitRawRow>(selectPlan))
      if (!row) {
        throw new RuntimeException(`Failed to read upserted rate limit key "${rlKey}"`)
      }
      return row
    })
  }

  /**
   * Fetches an active (non-expired) rate limit record by prefixed key
   */
  protected async getRecord(rlKey: string): Promise<RateLimitRawRow | null> {
    const { target, tableRef, keyColumn, pointsColumn, expireColumn } = this.#table
    const selectCols = `${pointsColumn} AS ${quoteIdentifier('points', target)}, ${expireColumn} AS ${quoteIdentifier('expire', target)}`
    const now = BigInt(Date.now())

    const plan = this.#db.raw
      .sql(
        createTemplateStrings([
          `SELECT ${selectCols} FROM ${tableRef} WHERE ${keyColumn} = `,
          ` AND (${expireColumn} > `,
          ` OR ${expireColumn} IS NULL)`,
        ]),
        rlKey,
        now
      )
      .returnsRow(this.#rowSpec())
      .build()

    return readFirstRow<RateLimitRawRow>(this.#db.query<RateLimitRawRow>(plan))
  }

  /**
   * Deletes a rate limit record by prefixed key
   */
  protected async deleteRecord(rlKey: string): Promise<boolean> {
    const { tableRef, keyColumn } = this.#table
    const plan = this.#db.raw
      .sql(createTemplateStrings([`DELETE FROM ${tableRef} WHERE ${keyColumn} = `, ``]), rlKey)
      .affectedCount()
      .build()

    const stats = await this.#db.execute(plan)
    return stats.affectedRows > 0
  }

  /**
   * Computes remaining milliseconds before reset from a raw row
   */
  #msBeforeNext(row: RateLimitRawRow): number {
    return row.expire !== null ? Math.max(Number(row.expire) - Date.now(), 0) : -1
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

    const row = await this.upsertRecord(rlKey, consumeAmount, this.#duration * 1000, false)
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
        await this.upsertRecord(rlKey, consumed, msBeforeNext, true)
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
    const row = await this.upsertRecord(rlKey, incrementAmount, this.#duration * 1000, false)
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
    const row = await this.upsertRecord(rlKey, -decrementAmount, this.#duration * 1000, false)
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

    await this.upsertRecord(rlKey, consumed, msDuration, true)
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

    await this.upsertRecord(rlKey, requests, msDuration, true)
    debug('set key %s to %d requests for %dms', rlKey, requests, msDuration)
    return this.makeLimiterResponse(requests, msDuration)
  }

  /**
   * Deletes the given key from both the database and in-memory block cache
   */
  async delete(key: string | number): Promise<boolean> {
    const rlKey = this.getKey(key)
    debug('deleting key %s', rlKey)
    const deleted = await this.deleteRecord(rlKey)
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
    const row = await this.getRecord(rlKey)
    debug('fetched key %s: %O', rlKey, row)

    if (!row) {
      return null
    }

    return this.makeLimiterResponse(row.points, this.#msBeforeNext(row))
  }

  /**
   * Deletes all rows expired before `before` (defaults to 1 hour ago)
   */
  async clearExpired(before: number = Date.now() - CLEAR_EXPIRED_OLDER_THAN_MS): Promise<number> {
    const { tableRef, expireColumn } = this.#table
    const plan = this.#db.raw
      .sql(
        createTemplateStrings([`DELETE FROM ${tableRef} WHERE ${expireColumn} < `, ``]),
        BigInt(before)
      )
      .affectedCount()
      .build()

    const stats = await this.#db.execute(plan)
    return stats.affectedRows
  }

  /**
   * Clears all rate limit rows from the table and resets in-memory blocked keys
   */
  async clear(): Promise<void> {
    debug('clearing rate limit table %s', this.#table.tableRef)
    this.deleteInMemoryBlockedKeys()
    const plan = this.#db.raw
      .sql(createTemplateStrings([`DELETE FROM ${this.#table.tableRef}`]))
      .affectedCount()
      .build()

    await this.#db.execute(plan)
  }
}
