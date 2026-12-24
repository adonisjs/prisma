/*
 * @adonisjs/prisma
 *
 * (c) AdonisJS
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import type { LimiterConsumptionOptions, LimiterStoreBaseConfig } from '@adonisjs/limiter/types'
import type {
  PrismaDbLoader,
  PrismaSqlClientLike,
  PrismaSqlQueryClientLike,
  PrismaSqlTarget,
} from '../../src/types.ts'

export type { PrismaDbLoader, PrismaSqlClientLike, PrismaSqlQueryClientLike, PrismaSqlTarget }

/**
 * Expected logical fields on a Prisma rate limit model.
 * Use Prisma's `@map` / `@@map` attributes for custom column or table names.
 */
export type RateLimitRow = {
  key: string
  points: number
  expire: bigint | null
}

/**
 * Decoded rate limit state returned by internal limiter SQL clients
 */
export type RateLimitRecord = {
  points: number
  expire: bigint | null
}

/**
 * Minimal Prisma 8 SQL ORM collection shape for a rate limit model
 */
export type RateLimitCollection = {
  create(data: RateLimitRow): Promise<RateLimitRow>
  where(filter: { key: string }): {
    first(): Promise<RateLimitRow | null>
    deleteAndCount(): Promise<number>
  }
}

/**
 * Options shared by `prismaStore(...)` and `PrismaLimiterStore`
 */
export type PrismaLimiterBaseOptions = LimiterStoreBaseConfig & {
  /**
   * Automatically clear keys that expired more than 1 hour ago every 5 minutes.
   * Defaults to `true`.
   */
  clearExpiredByTimeout?: boolean
}

/**
 * Config accepted by `prismaStore(...)` in `config/limiter.ts`
 */
export type PrismaLimiterStoreFactoryConfig<
  Client extends PrismaSqlClientLike<any> = PrismaSqlClientLike<any>,
> = Omit<PrismaLimiterBaseOptions, keyof LimiterConsumptionOptions> & {
  /**
   * Prisma client instance or lazy module loader (`() => import('#prisma/db')`)
   */
  db: PrismaDbLoader<Client>

  /**
   * Selects the Prisma rate limit model collection from the client
   *
   * @example
   * model: (db) => db.orm.public.RateLimit
   */
  model: (db: Client) => RateLimitCollection
}

/**
 * Config accepted when instantiating `PrismaLimiterStore` directly
 */
export type PrismaLimiterStoreConfig<
  Client extends PrismaSqlClientLike<any> = PrismaSqlClientLike<any>,
> = PrismaLimiterBaseOptions &
  LimiterConsumptionOptions & {
    /**
     * Prisma SQL client instance
     */
    db: Client

    /**
     * Prisma rate limit model collection (e.g. `db.orm.public.RateLimit`)
     */
    model: RateLimitCollection
  }
