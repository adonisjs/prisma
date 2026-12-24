/*
 * @adonisjs/prisma
 *
 * (c) AdonisJS
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import { test } from '@japa/runner'
import { InvalidArgumentsException, RuntimeException } from '@adonisjs/core/exceptions'
import { LimiterResponse, errors } from '@adonisjs/limiter'

import { PrismaLimiterStore } from '../../modules/limiter/store.ts'
import { createDatabase, timeTravel } from '../helpers.ts'

test.group('Limiter store | Prisma | setup', () => {
  test('define readonly properties', async ({ assert }) => {
    const { db, rateLimits } = await createDatabase()
    const store = new PrismaLimiterStore({
      db,
      model: rateLimits,
      duration: '1 minute',
      requests: 5,
      blockDuration: '2 minutes',
      clearExpiredByTimeout: false,
    })

    assert.equal(store.name, 'database')
    assert.equal(store.requests, 5)
    assert.equal(store.duration, 60)
    assert.equal(store.blockDuration, 120)
  })

  test('throw error when target is unsupported', async ({ assert }) => {
    assert.throws(
      () =>
        new PrismaLimiterStore({
          db: { contract: { target: 'mongo' } } as any,
          model: { contract: { target: 'mongo' }, tableName: 'RateLimit' } as any,
          duration: '1 minute',
          requests: 5,
        }),
      RuntimeException,
      'Unsupported Prisma target "mongo"'
    )
  })

  test('validate in-memory block options', async ({ assert }) => {
    const { db, rateLimits } = await createDatabase()

    assert.throws(
      () =>
        new PrismaLimiterStore({
          db,
          model: rateLimits,
          duration: '1 minute',
          requests: 5,
          inMemoryBlockOnConsumed: 3,
          clearExpiredByTimeout: false,
        }),
      InvalidArgumentsException,
      'inMemoryBlockOnConsumed option must be greater or equal "requests" option'
    )

    assert.throws(
      () =>
        new PrismaLimiterStore({
          db,
          model: rateLimits,
          duration: '1 minute',
          requests: 5,
          inMemoryBlockDuration: '1 minute',
          clearExpiredByTimeout: false,
        }),
      InvalidArgumentsException,
      'inMemoryBlockOnConsumed option must be set up'
    )
  })
})

test.group('Limiter store | Prisma | consume', () => {
  test('consume points using the prisma store', async ({ assert }) => {
    const { db, rateLimits } = await createDatabase()
    const store = new PrismaLimiterStore({
      db,
      model: rateLimits,
      duration: '1 minute',
      requests: 5,
      clearExpiredByTimeout: false,
    })

    const response = await store.consume('ip_localhost')
    assert.instanceOf(response, LimiterResponse)
    assert.containSubset(response.toJSON(), {
      limit: 5,
      remaining: 4,
      consumed: 1,
    })
    assert.closeTo(response.availableIn, 60, 5)

    const second = await store.consume('ip_localhost', 2)
    assert.containSubset(second.toJSON(), {
      limit: 5,
      remaining: 2,
      consumed: 3,
    })
  })

  test('throw E_TOO_MANY_REQUESTS when no points are left', async ({ assert }) => {
    const { db, rateLimits } = await createDatabase()
    const store = new PrismaLimiterStore({
      db,
      model: rateLimits,
      duration: '1 minute',
      requests: 1,
      clearExpiredByTimeout: false,
    })

    await store.consume('ip_localhost')
    let caught: any
    try {
      await store.consume('ip_localhost')
    } catch (error) {
      caught = error
    }

    assert.instanceOf(caught, errors.E_TOO_MANY_REQUESTS)
    assert.containSubset(caught.response.toJSON(), {
      limit: 1,
      remaining: 0,
      consumed: 2,
    })
    assert.closeTo(caught.response.availableIn, 60, 5)
  })

  test('block key for blockDuration when all points have been consumed', async ({ assert }) => {
    const { db, rateLimits } = await createDatabase()
    const store = new PrismaLimiterStore({
      db,
      model: rateLimits,
      duration: '1 minute',
      requests: 1,
      blockDuration: '2 minutes',
      clearExpiredByTimeout: false,
    })

    await store.consume('ip_localhost')
    let caught: any
    try {
      await store.consume('ip_localhost')
    } catch (error) {
      caught = error
    }

    assert.instanceOf(caught, errors.E_TOO_MANY_REQUESTS)
    assert.containSubset(caught.response.toJSON(), {
      limit: 1,
      remaining: 0,
      consumed: 2,
    })
    assert.closeTo(caught.response.availableIn, 120, 5)
  })

  test('increment request counter even when the key has consumed all requests', async ({
    assert,
  }) => {
    const { db, rateLimits } = await createDatabase()
    const store = new PrismaLimiterStore({
      db,
      model: rateLimits,
      duration: '1 minute',
      requests: 2,
      clearExpiredByTimeout: false,
    })

    await store.consume('ip_localhost')
    await store.consume('ip_localhost')
    await assert.rejects(() => store.consume('ip_localhost'), errors.E_TOO_MANY_REQUESTS)
    await assert.rejects(() => store.consume('ip_localhost'), errors.E_TOO_MANY_REQUESTS)

    const response = await store.get('ip_localhost')
    assert.instanceOf(response, LimiterResponse)
    assert.equal(response!.consumed, 4)
  })

  test('do not increment database counter when blocking keys in memory', async ({ assert }) => {
    const { db, rateLimits } = await createDatabase()
    const store = new PrismaLimiterStore({
      db,
      model: rateLimits,
      duration: '1 minute',
      inMemoryBlockOnConsumed: 2,
      inMemoryBlockDuration: '1 minute',
      requests: 2,
      clearExpiredByTimeout: false,
    })

    await store.consume('ip_localhost')
    await store.consume('ip_localhost')
    await assert.rejects(() => store.consume('ip_localhost'), errors.E_TOO_MANY_REQUESTS)
    await assert.rejects(() => store.consume('ip_localhost'), errors.E_TOO_MANY_REQUESTS)
    await assert.rejects(() => store.consume('ip_localhost'), errors.E_TOO_MANY_REQUESTS)
    await assert.rejects(() => store.consume('ip_localhost'), errors.E_TOO_MANY_REQUESTS)

    const response = await store.get('ip_localhost')
    assert.instanceOf(response, LimiterResponse)
    assert.equal(response!.consumed, 3)

    store.deleteInMemoryBlockedKeys()
    await assert.rejects(() => store.consume('ip_localhost'), errors.E_TOO_MANY_REQUESTS)

    const freshResponse = await store.get('ip_localhost')
    assert.equal(freshResponse!.consumed, 4)
  })

  test('reset window after duration expires', async ({ assert }) => {
    const { db, rateLimits } = await createDatabase()
    const store = new PrismaLimiterStore({
      db,
      model: rateLimits,
      duration: '1 minute',
      requests: 1,
      clearExpiredByTimeout: false,
    })

    await store.consume('ip_localhost')
    await assert.rejects(() => store.consume('ip_localhost'), errors.E_TOO_MANY_REQUESTS)

    timeTravel(65)
    assert.isNull(await store.get('ip_localhost'))

    const fresh = await store.consume('ip_localhost')
    assert.containSubset(fresh.toJSON(), {
      limit: 1,
      remaining: 0,
      consumed: 1,
    })
  })

  test('handle concurrent consume calls atomically without lost updates', async ({ assert }) => {
    const { db, rateLimits } = await createDatabase()
    const store = new PrismaLimiterStore({
      db,
      model: rateLimits,
      duration: '1 minute',
      requests: 3,
      clearExpiredByTimeout: false,
    })

    const results = await Promise.allSettled([
      store.consume('concurrent_key'),
      store.consume('concurrent_key'),
      store.consume('concurrent_key'),
      store.consume('concurrent_key'),
      store.consume('concurrent_key'),
    ])

    const fulfilled = results.filter((r) => r.status === 'fulfilled')
    const rejected = results.filter((r) => r.status === 'rejected')

    assert.lengthOf(fulfilled, 3)
    assert.lengthOf(rejected, 2)
    for (const item of rejected) {
      assert.instanceOf(item.reason, errors.E_TOO_MANY_REQUESTS)
    }

    const current = await store.get('concurrent_key')
    assert.equal(current!.consumed, 5)
    assert.equal(current!.remaining, 0)
  })

  test('support custom @map columns, @@map table name, and Postgres namespaces', async ({
    assert,
  }) => {
    const { db, customRateLimits } = await createDatabase()
    const store = new PrismaLimiterStore({
      db,
      model: customRateLimits,
      duration: '1 minute',
      requests: 2,
      keyPrefix: 'custom',
      clearExpiredByTimeout: false,
    })

    const first = await store.consume('user_1')
    assert.containSubset(first.toJSON(), { limit: 2, remaining: 1, consumed: 1 })

    const second = await store.consume('user_1')
    assert.containSubset(second.toJSON(), { limit: 2, remaining: 0, consumed: 2 })

    await assert.rejects(() => store.consume('user_1'), errors.E_TOO_MANY_REQUESTS)

    const fetched = await store.get('user_1')
    assert.equal(fetched!.consumed, 3)

    assert.isTrue(await store.delete('user_1'))
    assert.isNull(await store.get('user_1'))
  })

  test('throw database error when underlying table does not exist', async ({ assert }) => {
    const { dialect, db, rateLimits } = await createDatabase()
    const dropSql =
      dialect === 'pg'
        ? 'DROP TABLE "public"."RateLimit"'
        : dialect === 'sqlite'
          ? 'DROP TABLE "RateLimit"'
          : 'DROP TABLE `RateLimit`'

    await db.execute(
      db.raw
        .sql([dropSql] as unknown as TemplateStringsArray)
        .affectedCount()
        .build()
    )

    const store = new PrismaLimiterStore({
      db,
      model: rateLimits,
      duration: '1 minute',
      requests: 1,
      clearExpiredByTimeout: false,
    })

    await assert.rejects(() => store.consume('ip_localhost'))
  })
})

test.group('Limiter store | Prisma | get, set, block, delete, clear', () => {
  test('get returns state for existing key and null when missing', async ({ assert }) => {
    const { db, rateLimits } = await createDatabase()
    const store = new PrismaLimiterStore({
      db,
      model: rateLimits,
      duration: '1 minute',
      requests: 5,
      clearExpiredByTimeout: false,
    })

    assert.isNull(await store.get('ip_localhost'))

    await store.consume('ip_localhost')
    const response = await store.get('ip_localhost')
    assert.instanceOf(response, LimiterResponse)
    assert.containSubset(response!.toJSON(), {
      limit: 5,
      remaining: 4,
      consumed: 1,
    })
    assert.closeTo(response!.availableIn, 60, 5)
  })

  test('set requests consumed and overwrite existing points', async ({ assert }) => {
    const { db, rateLimits } = await createDatabase()
    const store = new PrismaLimiterStore({
      db,
      model: rateLimits,
      duration: '1 minute',
      requests: 5,
      clearExpiredByTimeout: false,
    })

    await store.consume('ip_localhost')
    await store.consume('ip_localhost')
    await store.consume('ip_localhost')

    const response = await store.set('ip_localhost', 2, '1 minute')
    const freshResponse = await store.get('ip_localhost')

    assert.containSubset(response.toJSON(), {
      limit: 5,
      remaining: 3,
      consumed: 2,
    })
    assert.closeTo(response.availableIn, 60, 5)
    assert.equal(response.remaining, freshResponse?.remaining)
    assert.equal(response.consumed, freshResponse?.consumed)

    const permanent = await store.set('forever_key', 1, 0)
    assert.equal(permanent.consumed, 1)
    assert.equal(permanent.availableIn, 0)
    timeTravel(3600)
    const stillThere = await store.get('forever_key')
    assert.equal(stillThere?.consumed, 1)
  })

  test('block key and disallow consume calls until deleted', async ({ assert }) => {
    const { db, rateLimits } = await createDatabase()
    const store = new PrismaLimiterStore({
      db,
      model: rateLimits,
      duration: '1 minute',
      requests: 5,
      clearExpiredByTimeout: false,
    })

    const response = await store.block('ip_localhost', '2 minutes')
    assert.containSubset(response.toJSON(), {
      limit: 5,
      remaining: 0,
      consumed: 6,
      availableIn: 120,
    })

    await assert.rejects(() => store.consume('ip_localhost'), errors.E_TOO_MANY_REQUESTS)

    assert.isTrue(await store.delete('ip_localhost'))
    assert.isFalse(await store.delete('ip_localhost'))
    assert.isNull(await store.get('ip_localhost'))
    await assert.doesNotReject(() => store.consume('ip_localhost'))
  })

  test('clear removes all rows and clearExpired deletes only expired rows', async ({ assert }) => {
    const { db, rateLimits } = await createDatabase()
    const store = new PrismaLimiterStore({
      db,
      model: rateLimits,
      duration: '1 minute',
      requests: 5,
      clearExpiredByTimeout: false,
    })

    await store.set('old_key', 1, '10 seconds')
    await store.set('fresh_key', 1, '10 minutes')

    timeTravel(20)
    const removed = await store.clearExpired(Date.now())
    assert.equal(removed, 1)
    assert.isNull(await store.get('old_key'))
    assert.isNotNull(await store.get('fresh_key'))

    await store.clear()
    assert.isNull(await store.get('fresh_key'))
  })
})

test.group('Limiter store | Prisma | increment & decrement', () => {
  test('increment creates or updates key without throwing past the limit', async ({ assert }) => {
    const { db, rateLimits } = await createDatabase()
    const store = new PrismaLimiterStore({
      db,
      model: rateLimits,
      duration: '1 minute',
      requests: 1,
      clearExpiredByTimeout: false,
    })

    const first = await store.increment('ip_localhost')
    assert.containSubset(first.toJSON(), { limit: 1, remaining: 0, consumed: 1 })

    const second = await store.increment('ip_localhost')
    assert.containSubset(second.toJSON(), { limit: 1, remaining: 0, consumed: 2 })

    const third = await store.increment('ip_localhost', 2)
    assert.containSubset(third.toJSON(), { limit: 1, remaining: 0, consumed: 4 })
  })

  test('decrement reduces count without going below zero and initializes missing keys', async ({
    assert,
  }) => {
    const { db, rateLimits } = await createDatabase()
    const store = new PrismaLimiterStore({
      db,
      model: rateLimits,
      duration: '1 minute',
      requests: 5,
      clearExpiredByTimeout: false,
    })

    const missing = await store.decrement('new_key')
    assert.containSubset(missing.toJSON(), { limit: 5, remaining: 5, consumed: 0 })

    await store.consume('ip_localhost', 2)
    const dec1 = await store.decrement('ip_localhost')
    assert.containSubset(dec1.toJSON(), { limit: 5, remaining: 4, consumed: 1 })

    const dec2 = await store.decrement('ip_localhost', 5)
    assert.containSubset(dec2.toJSON(), { limit: 5, remaining: 5, consumed: 0 })

    const dec3 = await store.decrement('ip_localhost')
    assert.containSubset(dec3.toJSON(), { limit: 5, remaining: 5, consumed: 0 })
  })
})
