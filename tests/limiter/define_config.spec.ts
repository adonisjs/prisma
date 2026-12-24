/*
 * @adonisjs/prisma
 *
 * (c) AdonisJS
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import { test } from '@japa/runner'
import { AppFactory } from '@adonisjs/core/factories/app'
import { LimiterManager, defineConfig, errors, stores } from '@adonisjs/limiter'

import type postgres from '@prisma/orm-postgres/runtime'
import type { Contract as PgContract } from '../fixtures/pg/contract.d.ts'

import { prismaStore } from '../../modules/limiter/define_config.ts'
import { createDatabase, createEmitter, createHttpContext } from '../helpers.ts'

test.group('Limiter | defineConfig & integration', () => {
  test('lazily resolve db loader and work end-to-end with LimiterManager and HttpLimiter', async ({
    assert,
    fs,
  }) => {
    const { db, rateLimits } = await createDatabase()
    let loaderCalls = 0

    const configProvider = defineConfig({
      default: 'database',
      stores: {
        database: prismaStore({
          db: async () => {
            loaderCalls++
            return { db }
          },
          model: () => rateLimits,
          clearExpiredByTimeout: false,
        }),
        memory: stores.memory({}),
      },
    })

    assert.equal(loaderCalls, 0)

    const app = new AppFactory().create(fs.baseUrl, () => {})
    const resolvedConfig = await configProvider.resolver(app as any)
    assert.equal(loaderCalls, 1)

    const emitter = createEmitter()
    const exceededEvents: any[] = []
    emitter.on('limit:exceeded', (payload) => exceededEvents.push(payload))

    const manager = new LimiterManager(resolvedConfig, emitter)
    const throttle = manager.define('api', () => {
      return manager.allowRequests(2).every('1 minute').usingKey('user_42')
    })

    const ctx1 = createHttpContext()
    await throttle(ctx1, async () => {})
    assert.equal(ctx1.response.getHeader('X-RateLimit-Limit'), '2')
    assert.equal(ctx1.response.getHeader('X-RateLimit-Remaining'), '1')

    const ctx2 = createHttpContext()
    await throttle(ctx2, async () => {})
    assert.equal(ctx2.response.getHeader('X-RateLimit-Remaining'), '0')

    const ctx3 = createHttpContext()
    await assert.rejects(() => throttle(ctx3, async () => {}), errors.E_TOO_MANY_REQUESTS)
    assert.lengthOf(exceededEvents, 1)
    assert.equal(exceededEvents[0].key, 'api_user_42')

    await manager.clear(['database'])
    const ctx4 = createHttpContext()
    await throttle(ctx4, async () => {})
    assert.equal(ctx4.response.getHeader('X-RateLimit-Remaining'), '1')
  })

  test('support attempt and penalize flows through LimiterManager', async ({ assert, fs }) => {
    const { db, rateLimits } = await createDatabase()
    const configProvider = defineConfig({
      default: 'database',
      stores: {
        database: prismaStore({
          db,
          model: () => rateLimits,
          clearExpiredByTimeout: false,
        }),
      },
    })

    const app = new AppFactory().create(fs.baseUrl, () => {})
    const manager = new LimiterManager(await configProvider.resolver(app as any))
    const loginLimiter = manager.use({
      requests: 2,
      duration: '1 minute',
      blockDuration: '5 minutes',
    })

    await assert.rejects(
      () =>
        loginLimiter.penalize('login_alice', () => {
          throw new Error('Bad password')
        }),
      /Bad password/
    )
    await assert.rejects(
      () =>
        loginLimiter.penalize('login_alice', () => {
          throw new Error('Bad password')
        }),
      /Bad password/
    )

    const [blockedError, result] = await loginLimiter.penalize('login_alice', () => 'ok')
    assert.instanceOf(blockedError, errors.E_TOO_MANY_REQUESTS)
    assert.isNull(result)
    assert.isTrue(await loginLimiter.isBlocked('login_alice'))
  })

  test('enforce rate limit model shape at compile time', async () => {
    type PgClient = ReturnType<typeof postgres<PgContract>>
    const loadDb = async () => ({ db: null as unknown as PgClient })

    prismaStore({
      db: loadDb,
      model: (db) => db.orm.public.RateLimit,
    })

    prismaStore({
      db: loadDb,
      model: (db) => db.orm.identity.CustomRateLimit,
    })

    prismaStore({
      db: loadDb,
      // @ts-expect-error User model does not match RateLimitCollection shape
      model: (db) => db.orm.public.User,
    })
  })
})
