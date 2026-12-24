/*
 * @adonisjs/prisma
 *
 * (c) AdonisJS
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import { BasePrismaClient } from '../../../src/prisma_client.ts'
import type { PrismaSqlClientLike } from '../../../src/types.ts'
import type { RateLimitCollection } from '../types.ts'
import type { BaseLimiterClient } from './base.ts'
import { PostgresLimiterClient } from './postgres.ts'
import { SqliteLimiterClient } from './sqlite.ts'
import { MysqlLimiterClient } from './mysql.ts'

/**
 * Creates the dialect-specific limiter client for the active Prisma 8 SQL target
 */
export function createLimiterClient(
  db: PrismaSqlClientLike<any>,
  model: RateLimitCollection
): BaseLimiterClient {
  const metadata = BasePrismaClient.inspectModel(model, db)

  switch (metadata.target) {
    case 'postgres':
      return new PostgresLimiterClient(db, metadata)
    case 'sqlite':
      return new SqliteLimiterClient(db, metadata)
    case 'mysql':
    case 'mariadb':
      return new MysqlLimiterClient(db, metadata)
  }
}
