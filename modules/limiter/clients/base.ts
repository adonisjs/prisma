/*
 * @adonisjs/prisma
 *
 * (c) AdonisJS
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import { RuntimeException } from '@adonisjs/core/exceptions'
import { BasePrismaClient } from '../../../src/prisma_client.ts'
import type { InspectedModelMetadata, PrismaSqlClientLike } from '../../../src/types.ts'
import type { RateLimitRecord } from '../types.ts'

/**
 * Base Prisma client for `@adonisjs/limiter`. Implements dialect-agnostic
 * reads, deletes, and cleanup while delegating atomic upserts to dialect
 * subclasses (`PostgresLimiterClient`, `SqliteLimiterClient`, `MysqlLimiterClient`).
 */
export abstract class BaseLimiterClient extends BasePrismaClient {
  protected readonly keyColumn: string
  protected readonly pointsColumn: string
  protected readonly expireColumn: string
  protected readonly returningColumns: string
  protected readonly rowSpec: {
    points: string
    expire: { codecId: string; nullable: true }
  }

  constructor(db: PrismaSqlClientLike<any>, metadata: InspectedModelMetadata) {
    super(db, metadata)

    const pointsRawName = this.columnName('points')
    const expireRawName = this.columnName('expire')
    const pointsCodec = this.columnCodec(pointsRawName)
    const expireCodec = this.columnCodec(expireRawName)

    if (!pointsCodec || !expireCodec) {
      throw new RuntimeException(
        `Unable to resolve "points" and "expire" column codecs for Prisma table "${metadata.tableName}". Ensure the model defines "key", "points", and "expire" fields.`
      )
    }

    this.keyColumn = this.quotedColumn('key')
    this.pointsColumn = this.quotedColumn('points')
    this.expireColumn = this.quotedColumn('expire')
    this.returningColumns = `${this.pointsColumn} AS ${this.quote('points')}, ${this.expireColumn} AS ${this.quote('expire')}`
    this.rowSpec = {
      points: pointsCodec,
      expire: { codecId: expireCodec, nullable: true },
    }
  }

  /**
   * Atomically inserts or updates a rate limit row and returns the resulting state
   */
  abstract upsert(
    rlKey: string,
    points: number,
    msDuration: number,
    forceExpire: boolean
  ): Promise<RateLimitRecord>

  /**
   * Fetches an active (non-expired) rate limit row for the given prefixed key
   */
  get(rlKey: string): Promise<RateLimitRecord | null> {
    const now = BigInt(Date.now())
    const query = this
      .sql`SELECT ${this.raw(this.returningColumns)} FROM ${this.raw(this.tableRef)} WHERE ${this.raw(this.keyColumn)} = ${rlKey} AND (${this.raw(this.expireColumn)} > ${now} OR ${this.raw(this.expireColumn)} IS NULL) LIMIT 1`

    return this.queryFirst<RateLimitRecord>(query, this.rowSpec)
  }

  /**
   * Deletes a single rate limit row by prefixed key
   */
  async delete(rlKey: string): Promise<boolean> {
    const query = this
      .sql`DELETE FROM ${this.raw(this.tableRef)} WHERE ${this.raw(this.keyColumn)} = ${rlKey}`
    const stats = await this.execute(query)
    return stats.affectedRows > 0
  }

  /**
   * Deletes all rows expired before `before` (Unix epoch milliseconds)
   */
  async clearExpired(before: number): Promise<number> {
    const query = this
      .sql`DELETE FROM ${this.raw(this.tableRef)} WHERE ${this.raw(this.expireColumn)} < ${BigInt(before)}`
    const stats = await this.execute(query)
    return stats.affectedRows
  }

  /**
   * Removes all rows from the rate limit table
   */
  async clear(): Promise<void> {
    const query = this.sql`DELETE FROM ${this.raw(this.tableRef)}`
    await this.execute(query)
  }
}
