/*
 * @adonisjs/prisma
 *
 * (c) AdonisJS
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import { RuntimeException } from '@adonisjs/core/exceptions'
import type { PrismaSqlQueryClientLike } from '../../../src/types.ts'
import type { RateLimitRecord } from '../types.ts'
import { BaseLimiterClient } from './base.ts'

/**
 * MySQL & MariaDB limiter client using `INSERT ... ON DUPLICATE KEY UPDATE`
 * paired with a transactional `SELECT ... LIMIT 1` read-back.
 */
export class MysqlLimiterClient extends BaseLimiterClient {
  upsert(
    rlKey: string,
    points: number,
    msDuration: number,
    forceExpire: boolean
  ): Promise<RateLimitRecord> {
    const now = BigInt(Date.now())
    const expire = msDuration > 0 ? now + BigInt(msDuration) : this.raw('NULL')

    return this.db.transaction(async (tx: PrismaSqlQueryClientLike<any>) => {
      const upsertQuery = forceExpire
        ? this
            .sql`INSERT INTO ${this.raw(this.tableRef)} (${this.raw(this.keyColumn)}, ${this.raw(this.pointsColumn)}, ${this.raw(this.expireColumn)})
            VALUES (${rlKey}, ${points}, ${expire})
            ON DUPLICATE KEY UPDATE
              ${this.raw(this.pointsColumn)} = ${points},
              ${this.raw(this.expireColumn)} = ${expire}`
        : this
            .sql`INSERT INTO ${this.raw(this.tableRef)} (${this.raw(this.keyColumn)}, ${this.raw(this.pointsColumn)}, ${this.raw(this.expireColumn)})
            VALUES (${rlKey}, ${points}, ${expire})
            ON DUPLICATE KEY UPDATE
              ${this.raw(this.pointsColumn)} = IF(${this.raw(this.expireColumn)} <= ${now}, ${points}, ${this.raw(this.pointsColumn)} + ${points}),
              ${this.raw(this.expireColumn)} = IF(${this.raw(this.expireColumn)} <= ${now}, ${expire}, ${this.raw(this.expireColumn)})`

      await this.execute(upsertQuery, tx)

      const selectQuery = this
        .sql`SELECT ${this.raw(this.returningColumns)} FROM ${this.raw(this.tableRef)} WHERE ${this.raw(this.keyColumn)} = ${rlKey} LIMIT 1`
      const row = await this.queryFirst<RateLimitRecord>(selectQuery, this.rowSpec, tx)
      if (!row) {
        throw new RuntimeException(`Failed to read upserted rate limit key "${rlKey}"`)
      }
      return row
    })
  }
}
