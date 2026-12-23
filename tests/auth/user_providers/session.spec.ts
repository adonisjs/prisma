/*
 * @adonisjs/prisma
 *
 * (c) AdonisJS
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import { test } from '@japa/runner'
import { Secret } from '@adonisjs/core/helpers'
import { SessionGuard } from '@adonisjs/auth/session'
import { RuntimeException } from '@adonisjs/core/exceptions'
import { AppFactory } from '@adonisjs/core/factories/app'

import {
  PrismaRememberMeTokensProvider,
  SessionPrismaUserProvider,
  SessionWithTokensPrismaUserProvider,
} from '../../../modules/auth/main.ts'
import { createDatabase, createEmitter, createHttpContext, uniqueEmail } from '../../helpers.ts'

test.group('Session user provider | Prisma', () => {
  test('lazily load and cache the auth service on first call', async ({ assert }) => {
    const { users } = await createDatabase()
    let loadCount = 0

    class AuthService {
      findById(id: number) {
        return users.where({ id }).first()
      }
    }

    const provider = new SessionPrismaUserProvider({
      service: async () => {
        loadCount++
        return { default: AuthService }
      },
    })

    const created = await users.create({
      email: uniqueEmail(),
      fullName: 'Virk',
      password: 'secret',
    })

    assert.equal(loadCount, 0)

    const found1 = await provider.findById(created.id)
    const found2 = await provider.findById(created.id)

    assert.equal(loadCount, 1)
    assert.equal(found1!.getId(), created.id)
    assert.deepEqual(found1!.getOriginal(), created)
    assert.equal(found2!.getId(), created.id)
  })

  test('resolve auth service class through the IoC container when app is provided', async ({
    assert,
    fs,
  }) => {
    const { users } = await createDatabase()
    const app = new AppFactory().create(fs.baseUrl, () => {})
    await app.init()

    let resolvedViaContainer = false
    class AuthService {
      findById(id: number) {
        return users.where({ id }).first()
      }
    }

    app.container.bind(AuthService, () => {
      resolvedViaContainer = true
      return new AuthService()
    })

    const provider = new SessionPrismaUserProvider(
      {
        service: async () => ({ default: AuthService }),
      },
      app as any
    )

    const created = await users.create({
      email: uniqueEmail(),
      fullName: 'Virk',
      password: 'secret',
    })

    const found = await provider.findById(created.id)
    assert.isTrue(resolvedViaContainer)
    assert.equal(found!.getId(), created.id)
  })

  test('return null when user does not exist', async ({ assert }) => {
    const { users } = await createDatabase()

    class AuthService {
      findById(id: number) {
        return users.where({ id }).first()
      }
    }

    const provider = new SessionPrismaUserProvider({
      service: async () => ({ default: AuthService }),
    })

    assert.isNull(await provider.findById(999999))
  })

  test('throw RuntimeException when rememberMeTokens is missing on service', async ({ assert }) => {
    const { users } = await createDatabase()

    class AuthService {
      findById(id: number) {
        return users.where({ id }).first()
      }
    }

    const provider = new SessionWithTokensPrismaUserProvider({
      service: async () => ({ default: AuthService }),
    })

    await assert.rejects(
      () => provider.verifyRememberToken(new Secret('foo.bar')),
      RuntimeException,
      /Cannot manage remember me tokens/
    )
  })

  test('authenticate with SessionGuard and support custom identifierKey and tokens selector', async ({
    assert,
  }) => {
    const { db, members, devices } = await createDatabase()

    class MerchantAuthService {
      identifierKey = 'uid' as const
      merchantRememberMeTokens = new PrismaRememberMeTokensProvider({
        db,
        tokens: devices,
        identifierKey: 'uid',
      })

      findById(uid: string) {
        return members.where({ uid }).first()
      }
    }

    const provider = new SessionWithTokensPrismaUserProvider({
      service: async () => ({ default: MerchantAuthService }),
      tokens: (service) => service.merchantRememberMeTokens,
    })

    const member = await members.create({
      login: uniqueEmail('merchant'),
      digest: 'secret',
    })

    const guard = new SessionGuard(
      'merchant',
      createHttpContext(),
      { useRememberMeTokens: true },
      createEmitter(),
      provider
    )

    assert.deepEqual(await guard.authenticateAsClient(member), {
      session: { auth_merchant: member.uid },
    })

    const token = await provider.createRememberToken(member, '7 days')
    const verified = await provider.verifyRememberToken(token.value!)
    assert.equal(verified!.tokenableId, member.uid)

    const recycled = await provider.recycleRememberToken(member, token.identifier, '7 days')
    assert.notEqual(recycled.identifier, token.identifier)
    assert.equal(await provider.deleteRemeberToken(member, recycled.identifier), 1)
  })

  test('throw RuntimeException via getId when user record has no primary key', async ({
    assert,
  }) => {
    const { users } = await createDatabase()

    class AuthService {
      findById(id: number) {
        return users.where({ id }).first()
      }
    }

    const provider = new SessionPrismaUserProvider({
      service: async () => ({ default: AuthService }),
    })

    const guardUser = await provider.createUserForGuard({} as any)
    assert.throws(
      () => guardUser.getId(),
      RuntimeException,
      'Cannot use user object for authentication. The value of "id" is undefined or null'
    )
  })
})
