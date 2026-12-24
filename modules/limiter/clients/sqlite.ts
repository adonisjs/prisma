/*
 * @adonisjs/prisma
 *
 * (c) AdonisJS
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import { RuntimeException } from '@adonisjs/core/exceptions'
import type { RateLimitRecord } from '../types.ts'
import { BaseLimiterClient } from './base.ts'

/**
 * SQLite limiter client using atomic `INSERT ... ON CONFLICT DO UPDATE ... RETURNING`
 */
export class SqliteLimiterClient extends BaseLimiterClient {
  async upsert(
    rlKey: string,
    points: number,
    msDuration: number,
    forceExpire: boolean
  ): Promise<RateLimitRecord> {
    const now = BigInt(Date.now())
    const expire = msDuration > 0 ? now + BigInt(msDuration) : this.raw('NULL')

    const query = forceExpire
      ? this
          .sql`INSERT INTO ${this.raw(this.tableRef)} (${this.raw(this.keyColumn)}, ${this.raw(this.pointsColumn)}, ${this.raw(this.expireColumn)})
          VALUES (${rlKey}, ${points}, ${expire})
          ON CONFLICT (${this.raw(this.keyColumn)}) DO UPDATE SET
            ${this.raw(this.pointsColumn)} = excluded.${this.raw(this.pointsColumn)},
            ${this.raw(this.expireColumn)} = excluded.${this.raw(this.expireColumn)}
          RETURNING ${this.raw(this.returningColumns)}`
      : this
          .sql`INSERT INTO ${this.raw(this.tableRef)} (${this.raw(this.keyColumn)}, ${this.raw(this.pointsColumn)}, ${this.raw(this.expireColumn)})
          VALUES (${rlKey}, ${points}, ${expire})
          ON CONFLICT (${this.raw(this.keyColumn)}) DO UPDATE SET
            ${this.raw(this.pointsColumn)} = CASE WHEN ${this.raw(this.tableRef)}.${this.raw(this.expireColumn)} IS NULL OR ${this.raw(this.tableRef)}.${this.raw(this.expireColumn)} > ${now} THEN ${this.raw(this.tableRef)}.${this.raw(this.pointsColumn)} + excluded.${this.raw(this.pointsColumn)} ELSE excluded.${this.raw(this.pointsColumn)} END,
            ${this.raw(this.expireColumn)} = CASE WHEN ${this.raw(this.tableRef)}.${this.raw(this.expireColumn)} IS NULL OR ${this.raw(this.tableRef)}.${this.raw(this.expireColumn)} > ${now} THEN ${this.raw(this.tableRef)}.${this.raw(this.expireColumn)} ELSE excluded.${this.raw(this.expireColumn)} END
          RETURNING ${this.raw(this.returningColumns)}`

    const row = await this.queryFirst<RateLimitRecord>(query, this.rowSpec)
    if (!row) {
      throw new RuntimeException(`Failed to upsert rate limit key "${rlKey}"`)
    }
    return row
  }
}
