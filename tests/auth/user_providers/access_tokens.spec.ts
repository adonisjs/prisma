/*
 * @adonisjs/prisma
 *
 * (c) AdonisJS
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import { test } from '@japa/runner'
import { AccessTokensGuard } from '@adonisjs/auth/access_tokens'
import { RuntimeException } from '@adonisjs/core/exceptions'

import {
  AccessTokensPrismaUserProvider,
  PrismaAccessTokensProvider,
} from '../../../modules/auth/main.ts'
import { createDatabase, createEmitter, createHttpContext, uniqueEmail } from '../../helpers.ts'

test.group('Access tokens user provider | Prisma', () => {
  test('authenticate, check abilities, and invalidate bearer token via AccessTokensGuard', async ({
    assert,
  }) => {
    const { db, users, accessTokens } = await createDatabase()

    class AuthService {
      accessTokens = new PrismaAccessTokensProvider({
        db,
        tokens: accessTokens,
      })

      findById(id: number): Promise<{ id: number; email: string; fullName: string | null } | null> {
        return users.select('id', 'email', 'fullName').where({ id }).first()
      }
    }

    const provider = new AccessTokensPrismaUserProvider({
      service: async () => ({ default: AuthService }),
    })

    const created = await users.create({
      email: uniqueEmail(),
      fullName: 'Alice',
      password: 'secret',
    })

    const clientGuard = new AccessTokensGuard('api', createHttpContext(), createEmitter(), provider)
    const { headers } = await clientGuard.authenticateAsClient(created, ['read'], {
      name: 'Mobile',
      expiresIn: '1h',
    })

    assert.match(headers!.authorization, /^Bearer oat_/)

    const requestGuard = new AccessTokensGuard(
      'api',
      createHttpContext(headers!.authorization),
      createEmitter(),
      provider
    )
    const authenticated = await requestGuard.authenticate()

    assert.equal(authenticated.id, created.id)
    assert.equal(authenticated.email, created.email)
    assert.notProperty(authenticated, 'password')
    assert.equal(authenticated.currentAccessToken.name, 'Mobile')
    assert.isTrue(authenticated.currentAccessToken.allows('read'))
    assert.isTrue(authenticated.currentAccessToken.denies('write'))

    assert.isTrue(await requestGuard.invalidateToken())
    assert.isFalse(
      await new AccessTokensGuard(
        'api',
        createHttpContext(headers!.authorization),
        createEmitter(),
        provider
      ).check()
    )
  })

  test('support multiple token guards on the same service via tokens selector', async ({
    assert,
  }) => {
    const { db, users, accessTokens } = await createDatabase()

    class AuthService {
      accessTokens = new PrismaAccessTokensProvider({
        db,
        tokens: accessTokens,
      })

      personalTokens = new PrismaAccessTokensProvider({
        db,
        tokens: accessTokens,
        type: 'personal_token',
        prefix: 'pat_',
      })

      findById(id: number) {
        return users.where({ id }).first()
      }
    }

    const apiProvider = new AccessTokensPrismaUserProvider({
      service: async () => ({ default: AuthService }),
    })
    const patProvider = new AccessTokensPrismaUserProvider({
      service: async () => ({ default: AuthService }),
      tokens: (service) => service.personalTokens,
    })

    const user = await users.create({
      email: uniqueEmail(),
      fullName: 'Alice',
      password: 'secret',
    })

    const patToken = await patProvider.createToken(user)
    assert.isTrue(patToken.value!.release().startsWith('pat_'))
    assert.isNull(await apiProvider.verifyToken(patToken.value!))
    assert.isNotNull(await patProvider.verifyToken(patToken.value!))
  })

  test('throw RuntimeException when accessTokens is missing on service', async ({ assert }) => {
    const { users } = await createDatabase()

    class AuthService {
      findById(id: number) {
        return users.where({ id }).first()
      }
    }

    const provider = new AccessTokensPrismaUserProvider({
      service: async () => ({ default: AuthService }),
    })

    const user = await users.create({
      email: uniqueEmail(),
      fullName: 'Alice',
      password: 'secret',
    })

    await assert.rejects(
      () => provider.createToken(user),
      RuntimeException,
      /Cannot manage access tokens/
    )
  })
})
