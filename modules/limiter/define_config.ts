/*
 * @adonisjs/prisma
 *
 * (c) AdonisJS
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import { configProvider } from '@adonisjs/core'
import type { ConfigProvider } from '@adonisjs/core/types'
import type { LimiterManagerStoreFactory } from '@adonisjs/limiter/types'

import { resolveDbClient } from '../../src/helpers.ts'
import type { PrismaSqlClientLike } from '../../src/types.ts'
import { PrismaLimiterStore } from './store.ts'
import type { PrismaLimiterStoreFactoryConfig } from './types.ts'

/**
 * Configures a Prisma-backed database store for `@adonisjs/limiter`.
 *
 * @example
 * defineConfig({
 *   default: env.get('LIMITER_STORE'),
 *   stores: {
 *     database: prismaStore({
 *       db: () => import('#prisma/db'),
 *       model: (db) => db.orm.public.RateLimit,
 *     }),
 *   },
 * })
 */
export function prismaStore<Client extends PrismaSqlClientLike<any>>(
  config: PrismaLimiterStoreFactoryConfig<Client>
): ConfigProvider<LimiterManagerStoreFactory> {
  return configProvider.create(async () => {
    const db = await resolveDbClient(config.db)
    const model = config.model(db)

    return (consumptionOptions) => {
      return new PrismaLimiterStore({
        ...config,
        ...consumptionOptions,
        db,
        model,
      })
    }
  })
}
