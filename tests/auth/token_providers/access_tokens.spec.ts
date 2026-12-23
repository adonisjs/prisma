/*
 * @adonisjs/prisma
 *
 * (c) AdonisJS
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import { test } from '@japa/runner'
import { Secret, base64 } from '@adonisjs/core/helpers'
import { AccessToken } from '@adonisjs/auth/access_tokens'
import { InvalidArgumentsException, RuntimeException } from '@adonisjs/core/exceptions'

import { PrismaAccessTokensProvider } from '../../../modules/auth/main.ts'
import { createDatabase, forgeToken, timeTravel, uniqueEmail } from '../../helpers.ts'

test.group('Access tokens provider | Prisma | create', () => {
  test('create token for a user', async ({ assert }) => {
    const { db, users, accessTokens } = await createDatabase()
    const provider = new PrismaAccessTokensProvider({ db, tokens: accessTokens })

    const user = await users.create({
      email: uniqueEmail(),
      fullName: 'Virk',
      password: 'secret',
    })

    const token = await provider.create(user)
    assert.exists(token.identifier)
    assert.instanceOf(token, AccessToken)
    assert.equal(token.tokenableId, user.id)
    assert.deepEqual(token.abilities, ['*'])
    assert.isNull(token.lastUsedAt)
    assert.isNull(token.expiresAt)
    assert.instanceOf(token.createdAt, Date)
    assert.instanceOf(token.updatedAt, Date)
    assert.isDefined(token.hash)
    assert.equal(token.type, 'auth_token')
    assert.isTrue(token.value!.release().startsWith('oat_'))
  })

  test('define token expiry and name', async ({ assert }) => {
    const { db, users, accessTokens } = await createDatabase()
    const provider = new PrismaAccessTokensProvider({ db, tokens: accessTokens })

    const user = await users.create({
      email: uniqueEmail(),
      fullName: 'Virk',
      password: 'secret',
    })

    const token = await provider.create(user, ['read', 'write'], {
      name: 'Mobile App',
      expiresIn: '20 mins',
    })

    assert.equal(token.name, 'Mobile App')
    assert.deepEqual(token.abilities, ['read', 'write'])
    assert.instanceOf(token.expiresAt, Date)
    assert.isFalse(token.isExpired())

    timeTravel(21 * 60)
    assert.isTrue(token.isExpired())
  })

  test('customize token type, prefix, secret length, and default expiry', async ({ assert }) => {
    const { db, users, accessTokens } = await createDatabase()
    const provider = new PrismaAccessTokensProvider({
      db,
      tokens: accessTokens,
      type: 'personal_token',
      prefix: 'pat_',
      expiresIn: '1h',
      tokenSecretLength: 48,
    })

    const user = await users.create({
      email: uniqueEmail(),
      fullName: 'Virk',
      password: 'secret',
    })

    const token = await provider.create(user)
    assert.equal(token.type, 'personal_token')
    assert.isTrue(token.value!.release().startsWith('pat_'))
    assert.instanceOf(token.expiresAt, Date)

    const decoded = AccessToken.decode('pat_', token.value!.release())
    assert.isNotNull(decoded)
    assert.match(decoded!.secret.release().slice(48), /^\d+$/)
  })

  test('throw InvalidArgumentsException when prefix is invalid', async ({ assert }) => {
    const { db, accessTokens } = await createDatabase()

    assert.throws(
      () => new PrismaAccessTokensProvider({ db, tokens: accessTokens, prefix: 'bad.*' }),
      InvalidArgumentsException
    )
  })

  test('throw RuntimeException when user id is missing', async ({ assert }) => {
    const { db, accessTokens } = await createDatabase()
    const provider = new PrismaAccessTokensProvider({ db, tokens: accessTokens })

    await assert.rejects(
      () => provider.create({} as any),
      RuntimeException,
      'Cannot use user object for managing access tokens. The value of "id" is undefined or null'
    )
  })

  test('support UUID string primary keys with custom identifierKey', async ({ assert }) => {
    const { db, members, apiKeys } = await createDatabase()
    const provider = new PrismaAccessTokensProvider({
      db,
      tokens: apiKeys,
      identifierKey: 'uid',
    })

    const member = await members.create({
      login: uniqueEmail('member'),
      digest: 'secret',
    })

    const token = await provider.create(member, ['projects:read'], { name: 'CLI' })
    assert.equal(token.tokenableId, member.uid)
    assert.isString(token.identifier)

    const verified = await provider.verify(token.value!)
    assert.isNotNull(verified)
    assert.equal(verified!.identifier, token.identifier)
    assert.equal(verified!.tokenableId, member.uid)
  })
})

test.group('Access tokens provider | Prisma | verify', () => {
  test('return access token and update lastUsedAt when token is valid', async ({ assert }) => {
    const { db, users, accessTokens } = await createDatabase()
    const provider = new PrismaAccessTokensProvider({ db, tokens: accessTokens })

    const user = await users.create({
      email: uniqueEmail(),
      fullName: 'Virk',
      password: 'secret',
    })

    const token = await provider.create(user, ['*'], { name: 'API' })
    const verified = await provider.verify(new Secret(token.value!.release()))

    assert.instanceOf(verified, AccessToken)
    assert.isUndefined(verified!.value)
    assert.equal(verified!.identifier, token.identifier)
    assert.equal(verified!.hash, token.hash)
    assert.equal(verified!.name, 'API')
    assert.instanceOf(verified!.lastUsedAt, Date)
  })

  test('return null when token is expired', async ({ assert }) => {
    const { db, users, accessTokens } = await createDatabase()
    const provider = new PrismaAccessTokensProvider({ db, tokens: accessTokens })

    const user = await users.create({
      email: uniqueEmail(),
      fullName: 'Virk',
      password: 'secret',
    })

    const token = await provider.create(user, ['*'], { expiresIn: '20 mins' })
    timeTravel(21 * 60)

    assert.isNull(await provider.verify(token.value!))
  })

  test('return null when token is deleted, malformed, forged, or mismatched type', async ({
    assert,
  }) => {
    const { db, users, accessTokens } = await createDatabase()
    const provider = new PrismaAccessTokensProvider({ db, tokens: accessTokens })
    const otherType = new PrismaAccessTokensProvider({
      db,
      tokens: accessTokens,
      type: 'personal_tokens',
    })

    const user = await users.create({
      email: uniqueEmail(),
      fullName: 'Virk',
      password: 'secret',
    })

    const token = await provider.create(user)
    const badId = new Secret(`oat_${base64.urlEncode('not-a-number')}.${base64.urlEncode('sec')}`)

    assert.isNull(await provider.verify(new Secret('invalid')))
    assert.isNull(await provider.verify(badId))
    assert.isNull(await provider.verify(forgeToken(token.value!)))
    assert.isNull(await otherType.verify(token.value!))

    // Failed verification must not touch lastUsedAt
    const found = await provider.find(user, token.identifier)
    assert.isNull(found!.lastUsedAt)

    await provider.delete(user, token.identifier)
    assert.isNull(await provider.verify(token.value!))
  })
})

test.group('Access tokens provider | Prisma | find & all', () => {
  test('find token scoped to owner and include expired tokens', async ({ assert }) => {
    const { db, users, accessTokens } = await createDatabase()
    const provider = new PrismaAccessTokensProvider({ db, tokens: accessTokens })

    const alice = await users.create({ email: uniqueEmail('alice'), fullName: null, password: 'x' })
    const bob = await users.create({ email: uniqueEmail('bob'), fullName: null, password: 'x' })

    const token = await provider.create(alice, ['*'], { expiresIn: '20 mins' })
    timeTravel(21 * 60)

    const found = await provider.find(alice, token.identifier)
    assert.isNotNull(found)
    assert.isTrue(found!.isExpired())
    assert.isUndefined(found!.value)

    assert.isNull(await provider.find(bob, token.identifier))
    assert.isNull(await provider.find(alice, 'bad-id'))
    assert.isNull(await provider.find(alice, 999999))
  })

  test('order all tokens by lastUsedAt desc nulls last, then id desc', async ({ assert }) => {
    const { db, users, accessTokens } = await createDatabase()
    const provider = new PrismaAccessTokensProvider({ db, tokens: accessTokens })

    const alice = await users.create({ email: uniqueEmail('alice'), fullName: null, password: 'x' })
    const bob = await users.create({ email: uniqueEmail('bob'), fullName: null, password: 'x' })

    const first = await provider.create(alice)
    const second = await provider.create(alice)
    const third = await provider.create(alice)
    await provider.create(bob)

    // Never used: ordered by descending id
    const initialTokens = await provider.all(alice)
    assert.deepEqual(
      initialTokens.map((t) => t.identifier),
      [third.identifier, second.identifier, first.identifier]
    )

    // Verify first token -> moves to the front
    await provider.verify(first.value!)
    const afterFirstUse = await provider.all(alice)
    assert.deepEqual(
      afterFirstUse.map((t) => t.identifier),
      [first.identifier, third.identifier, second.identifier]
    )

    // Verify second token later -> moves ahead of first
    timeTravel(60)
    await provider.verify(second.value!)
    const afterSecondUse = await provider.all(alice)
    assert.deepEqual(
      afterSecondUse.map((t) => t.identifier),
      [second.identifier, first.identifier, third.identifier]
    )
  })
})

test.group('Access tokens provider | Prisma | delete & invalidate', () => {
  test('delete single token and deleteAll scoped to owner and type', async ({ assert }) => {
    const { db, users, accessTokens } = await createDatabase()
    const provider = new PrismaAccessTokensProvider({ db, tokens: accessTokens })
    const other = new PrismaAccessTokensProvider({
      db,
      tokens: accessTokens,
      type: 'other',
      prefix: 'oth_',
    })

    const alice = await users.create({ email: uniqueEmail('alice'), fullName: null, password: 'x' })
    const bob = await users.create({ email: uniqueEmail('bob'), fullName: null, password: 'x' })

    const a1 = await provider.create(alice)
    await provider.create(alice)
    await other.create(alice)
    const b1 = await provider.create(bob)

    assert.equal(await provider.delete(bob, a1.identifier), 0)
    assert.equal(await provider.delete(alice, 'bad'), 0)
    assert.equal(await provider.delete(alice, a1.identifier), 1)
    assert.equal(await provider.deleteAll(alice), 1)

    assert.lengthOf(await provider.all(alice), 0)
    assert.lengthOf(await other.all(alice), 1)
    assert.lengthOf(await provider.all(bob), 1)
    assert.isNotNull(await provider.find(bob, b1.identifier))
  })

  test('invalidate valid token and return false for invalid tokens', async ({ assert }) => {
    const { db, users, accessTokens } = await createDatabase()
    const provider = new PrismaAccessTokensProvider({ db, tokens: accessTokens })

    const alice = await users.create({ email: uniqueEmail('alice'), fullName: null, password: 'x' })
    const token = await provider.create(alice)

    assert.isFalse(await provider.invalidate(new Secret('invalid')))
    assert.isFalse(await provider.invalidate(forgeToken(token.value!)))
    assert.isTrue(await provider.invalidate(token.value!))
    assert.isFalse(await provider.invalidate(token.value!))
    assert.isEmpty(await provider.all(alice))
  })
})
