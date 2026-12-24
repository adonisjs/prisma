/*
 * @adonisjs/prisma
 *
 * (c) AdonisJS
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import { RuntimeException } from '@adonisjs/core/exceptions'
import { raw, sql } from '../../../src/prisma_client.ts'
import type { PrismaSqlQueryClientLike } from '../../../src/types.ts'
import { BaseLimiterClient, type RateLimitRecord } from './base.ts'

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
    const expire = msDuration > 0 ? now + BigInt(msDuration) : raw('NULL')

    return this.db.transaction(async (tx: PrismaSqlQueryClientLike<any>) => {
      const upsertQuery = forceExpire
        ? sql`INSERT INTO ${raw(this.tableRef)} (${raw(this.keyColumn)}, ${raw(this.pointsColumn)}, ${raw(this.expireColumn)})
            VALUES (${rlKey}, ${points}, ${expire})
            ON DUPLICATE KEY UPDATE
              ${raw(this.pointsColumn)} = ${points},
              ${raw(this.expireColumn)} = ${expire}`
        : sql`INSERT INTO ${raw(this.tableRef)} (${raw(this.keyColumn)}, ${raw(this.pointsColumn)}, ${raw(this.expireColumn)})
            VALUES (${rlKey}, ${points}, ${expire})
            ON DUPLICATE KEY UPDATE
              ${raw(this.pointsColumn)} = IF(${raw(this.expireColumn)} <= ${now}, ${points}, ${raw(this.pointsColumn)} + ${points}),
              ${raw(this.expireColumn)} = IF(${raw(this.expireColumn)} <= ${now}, ${expire}, ${raw(this.expireColumn)})`

      await this.execute(upsertQuery, tx)

      const selectQuery = sql`SELECT ${raw(this.returningColumns)} FROM ${raw(this.tableRef)} WHERE ${raw(this.keyColumn)} = ${rlKey} LIMIT 1`
      const row = await this.queryFirst<RateLimitRecord>(selectQuery, this.rowSpec, tx)
      if (!row) {
        throw new RuntimeException(`Failed to read upserted rate limit key "${rlKey}"`)
      }
      return row
    })
  }
}
