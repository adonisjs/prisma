/*
 * @adonisjs/prisma
 *
 * (c) AdonisJS
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import { test } from '@japa/runner'
import { errors } from '@adonisjs/auth'
import { RememberMeToken } from '@adonisjs/auth/session'
import { Secret, base64 } from '@adonisjs/core/helpers'
import { RuntimeException } from '@adonisjs/core/exceptions'

import { PrismaRememberMeTokensProvider } from '../../../modules/auth/main.ts'
import { createDatabase, forgeToken, timeTravel, uniqueEmail } from '../../helpers.ts'

test.group('RememberMe tokens provider | Prisma | create', () => {
  test('create remember-me token for a user', async ({ assert }) => {
    const { db, users, rememberMeTokens } = await createDatabase()
    const provider = new PrismaRememberMeTokensProvider({ db, tokens: rememberMeTokens })

    const user = await users.create({
      email: uniqueEmail(),
      fullName: 'Virk',
      password: 'secret',
    })

    const token = await provider.create(user, '20 mins')
    assert.exists(token.identifier)
    assert.instanceOf(token, RememberMeToken)
    assert.equal(token.tokenableId, user.id)
    assert.instanceOf(token.expiresAt, Date)
    assert.instanceOf(token.createdAt, Date)
    assert.instanceOf(token.updatedAt, Date)
    assert.isDefined(token.hash)
    assert.exists(token.value)

    assert.isFalse(token.isExpired())
    timeTravel(21 * 60)
    assert.isTrue(token.isExpired())
  })

  test('throw RuntimeException when user id is missing', async ({ assert }) => {
    const { db, rememberMeTokens } = await createDatabase()
    const provider = new PrismaRememberMeTokensProvider({ db, tokens: rememberMeTokens })

    await assert.rejects(
      () => provider.create({} as any, '20 mins'),
      RuntimeException,
      'Cannot use user object for managing remember me tokens. The value of "id" is undefined or null'
    )
  })

  test('support UUID string primary keys with custom identifierKey', async ({ assert }) => {
    const { db, members, devices } = await createDatabase()
    const provider = new PrismaRememberMeTokensProvider({
      db,
      tokens: devices,
      identifierKey: 'uid',
    })

    const member = await members.create({
      login: uniqueEmail('member'),
      digest: 'secret',
    })

    const token = await provider.create(member, '7 days')
    assert.equal(token.tokenableId, member.uid)
    assert.isString(token.identifier)

    const verified = await provider.verify(token.value!)
    assert.isNotNull(verified)
    assert.equal(verified!.identifier, token.identifier)
  })
})

test.group('RememberMe tokens provider | Prisma | verify', () => {
  test('return remember-me token when valid and null when invalid or expired', async ({
    assert,
  }) => {
    const { db, users, rememberMeTokens } = await createDatabase()
    const provider = new PrismaRememberMeTokensProvider({ db, tokens: rememberMeTokens })

    const user = await users.create({
      email: uniqueEmail(),
      fullName: 'Virk',
      password: 'secret',
    })

    const token = await provider.create(user, '20 mins')
    const verified = await provider.verify(new Secret(token.value!.release()))
    assert.instanceOf(verified, RememberMeToken)
    assert.isUndefined(verified!.value)
    assert.equal(verified!.hash, token.hash)
    assert.equal(verified!.tokenableId, user.id)

    const badId = new Secret(`${base64.urlEncode('not-a-number')}.${base64.urlEncode('sec')}`)
    assert.isNull(await provider.verify(new Secret('invalid')))
    assert.isNull(await provider.verify(badId))
    assert.isNull(await provider.verify(forgeToken(token.value!)))

    timeTravel(21 * 60)
    assert.isNull(await provider.verify(token.value!))
  })
})

test.group('RememberMe tokens provider | Prisma | find, all & delete', () => {
  test('scope find, all, and delete to owner and order by descending id', async ({ assert }) => {
    const { db, users, rememberMeTokens } = await createDatabase()
    const provider = new PrismaRememberMeTokensProvider({ db, tokens: rememberMeTokens })

    const alice = await users.create({ email: uniqueEmail('alice'), fullName: null, password: 'x' })
    const bob = await users.create({ email: uniqueEmail('bob'), fullName: null, password: 'x' })

    const first = await provider.create(alice, '20 mins')
    const second = await provider.create(alice, '2 years')
    await provider.create(bob, '2 years')

    const aliceTokens = await provider.all(alice)
    assert.deepEqual(
      aliceTokens.map((t) => t.identifier),
      [second.identifier, first.identifier]
    )

    assert.isNotNull(await provider.find(alice, first.identifier))
    assert.isNull(await provider.find(bob, first.identifier))
    assert.isNull(await provider.find(alice, 'bad-id'))

    assert.equal(await provider.delete(bob, first.identifier), 0)
    assert.equal(await provider.delete(alice, 'bad-id'), 0)
    assert.equal(await provider.delete(alice, first.identifier), 1)
    assert.isNull(await provider.verify(first.value!))
  })
})

test.group('RememberMe tokens provider | Prisma | recycle', () => {
  test('delete old token and issue replacement atomically', async ({ assert }) => {
    const { db, users, rememberMeTokens } = await createDatabase()
    const provider = new PrismaRememberMeTokensProvider({ db, tokens: rememberMeTokens })

    const alice = await users.create({ email: uniqueEmail('alice'), fullName: null, password: 'x' })
    const bob = await users.create({ email: uniqueEmail('bob'), fullName: null, password: 'x' })

    const original = await provider.create(alice, '20 mins')

    await assert.rejects(
      () => provider.recycle(bob, original.identifier, '20 mins'),
      errors.E_UNAUTHORIZED_ACCESS
    )
    await assert.rejects(
      () => provider.recycle(alice, 'bad-id', '20 mins'),
      errors.E_UNAUTHORIZED_ACCESS
    )

    const replacement = await provider.recycle(alice, original.identifier, '20 mins')
    assert.isNull(await provider.find(alice, original.identifier))
    assert.isNotNull(await provider.find(alice, replacement.identifier))
    assert.notEqual(replacement.identifier, original.identifier)
  })

  test('roll back deletion if replacement insert fails', async ({ assert }) => {
    const { db, users, rememberMeTokens } = await createDatabase()
    const provider = new PrismaRememberMeTokensProvider({ db, tokens: rememberMeTokens })
    const failing = new PrismaRememberMeTokensProvider({
      db,
      tokens: (client) => {
        const collection = rememberMeTokens(client)
        return {
          where: (filter) => collection.where(filter),
          async create(): Promise<any> {
            throw new Error('insert failed')
          },
        }
      },
    })

    const alice = await users.create({ email: uniqueEmail('alice'), fullName: null, password: 'x' })
    const original = await provider.create(alice, '20 mins')

    await assert.rejects(
      () => failing.recycle(alice, original.identifier, '20 mins'),
      /insert failed/
    )

    const restored = await provider.verify(original.value!)
    assert.isNotNull(restored)
    assert.equal(restored!.identifier, original.identifier)
  })

  test('allow only one winner during concurrent recycle attempts', async ({ assert }) => {
    const { dialect, db, users, rememberMeTokens } = await createDatabase()
    const provider = new PrismaRememberMeTokensProvider({ db, tokens: rememberMeTokens })

    const alice = await users.create({ email: uniqueEmail('alice'), fullName: null, password: 'x' })
    const original = await provider.create(alice, '20 mins')

    const results = await Promise.allSettled([
      provider.recycle(alice, original.identifier, '20 mins'),
      provider.recycle(alice, original.identifier, '20 mins'),
    ])

    const fulfilled = results.filter((r) => r.status === 'fulfilled')
    const rejected = results.filter((r) => r.status === 'rejected')

    assert.lengthOf(fulfilled, 1)
    assert.lengthOf(rejected, 1)
    if (dialect === 'sqlite') {
      assert.instanceOf(rejected[0].reason, Error)
    } else {
      assert.instanceOf(rejected[0].reason, errors.E_UNAUTHORIZED_ACCESS)
    }
    assert.lengthOf(await provider.all(alice), 1)
  })
})
