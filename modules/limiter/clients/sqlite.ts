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
import { BaseLimiterClient, type RateLimitRecord } from './base.ts'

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
    const expire = msDuration > 0 ? now + BigInt(msDuration) : raw('NULL')

    const query = forceExpire
      ? sql`INSERT INTO ${raw(this.tableRef)} (${raw(this.keyColumn)}, ${raw(this.pointsColumn)}, ${raw(this.expireColumn)})
          VALUES (${rlKey}, ${points}, ${expire})
          ON CONFLICT (${raw(this.keyColumn)}) DO UPDATE SET
            ${raw(this.pointsColumn)} = excluded.${raw(this.pointsColumn)},
            ${raw(this.expireColumn)} = excluded.${raw(this.expireColumn)}
          RETURNING ${raw(this.returningColumns)}`
      : sql`INSERT INTO ${raw(this.tableRef)} (${raw(this.keyColumn)}, ${raw(this.pointsColumn)}, ${raw(this.expireColumn)})
          VALUES (${rlKey}, ${points}, ${expire})
          ON CONFLICT (${raw(this.keyColumn)}) DO UPDATE SET
            ${raw(this.pointsColumn)} = CASE WHEN ${raw(this.tableRef)}.${raw(this.expireColumn)} IS NULL OR ${raw(this.tableRef)}.${raw(this.expireColumn)} > ${now} THEN ${raw(this.tableRef)}.${raw(this.pointsColumn)} + excluded.${raw(this.pointsColumn)} ELSE excluded.${raw(this.pointsColumn)} END,
            ${raw(this.expireColumn)} = CASE WHEN ${raw(this.tableRef)}.${raw(this.expireColumn)} IS NULL OR ${raw(this.tableRef)}.${raw(this.expireColumn)} > ${now} THEN ${raw(this.tableRef)}.${raw(this.expireColumn)} ELSE excluded.${raw(this.expireColumn)} END
          RETURNING ${raw(this.returningColumns)}`

    const row = await this.queryFirst<RateLimitRecord>(query, this.rowSpec)
    if (!row) {
      throw new RuntimeException(`Failed to upsert rate limit key "${rlKey}"`)
    }
    return row
  }
}
