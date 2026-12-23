/*
 * @adonisjs/prisma
 *
 * (c) AdonisJS
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import { test } from '@japa/runner'
import { defineConfig } from '@adonisjs/auth'
import { sessionGuard } from '@adonisjs/auth/session'
import { tokensGuard } from '@adonisjs/auth/access_tokens'
import { basicAuthGuard } from '@adonisjs/auth/basic_auth'
import { AppFactory } from '@adonisjs/core/factories/app'
import { Emitter } from '@adonisjs/core/events'
import postgres from '@prisma/orm-postgres/runtime'
import { contractFromJson } from '@prisma/orm-postgres/static'
import type { Contract as PgContract } from '../fixtures/pg/contract.d.ts'
import pgJson from '../fixtures/pg/contract.json' with { type: 'json' }

import {
  PrismaAccessTokensProvider,
  PrismaRememberMeTokensProvider,
  basicAuthUserProvider,
  sessionUserProvider,
  tokensUserProvider,
} from '../../modules/auth/main.ts'
import type { TestUser } from '../helpers.ts'

test.group('Auth | defineConfig', () => {
  test('resolving auth config does not load the auth service during warmup', async ({
    assert,
    fs,
  }) => {
    let loaded = false
    const app = new AppFactory().create(fs.baseUrl, () => {})
    await app.init()
    app.container.singleton('emitter', () => new Emitter(app) as any)

    class AuthService {
      async findById(_id: number): Promise<TestUser | null> {
        return null
      }
      async verifyCredentials(_email: string, _password: string): Promise<TestUser | null> {
        return null
      }
    }

    const authConfig = defineConfig({
      default: 'web',
      guards: {
        web: sessionGuard({
          useRememberMeTokens: false,
          provider: sessionUserProvider({
            service: async () => {
              loaded = true
              return { default: AuthService }
            },
          }),
        }),
        basic: basicAuthGuard({
          provider: basicAuthUserProvider({
            service: async () => {
              loaded = true
              return { default: AuthService }
            },
          }),
        }),
      },
    })

    await authConfig.resolver(app as any)
    assert.isFalse(loaded)
  })

  test('enforce service contracts and user key types at compile time', ({ expectTypeOf }) => {
    const db = postgres({
      contract: contractFromJson<PgContract>(pgJson),
    })

    class FullAuthService {
      rememberMeTokens = new PrismaRememberMeTokensProvider({
        db,
        tokens: (client) => client.orm.public.RememberMeToken,
      })

      accessTokens = new PrismaAccessTokensProvider({
        db,
        tokens: (client) => client.orm.public.AccessToken,
      })

      personalTokens = new PrismaAccessTokensProvider({
        db,
        tokens: (client) => client.orm.public.AccessToken,
        type: 'personal',
        prefix: 'pat_',
      })

      findById(id: number) {
        return db.orm.public.User.select('id', 'email', 'fullName').where({ id }).first()
      }

      async verifyCredentials(email: string, _password: string) {
        return db.orm.public.User.select('id', 'email', 'fullName').where({ email }).first()
      }
    }

    class SessionOnlyService {
      findById(id: number) {
        return db.orm.public.User.where({ id }).first()
      }
    }

    class MemberAuthService {
      identifierKey = 'uid' as const

      rememberMeTokens = new PrismaRememberMeTokensProvider({
        db,
        tokens: (client) => client.orm.identity.Device,
        identifierKey: 'uid',
      })

      accessTokens = new PrismaAccessTokensProvider({
        db,
        tokens: (client) => client.orm.identity.ApiKey,
        identifierKey: 'uid',
      })

      findById(uid: string) {
        return db.orm.identity.Member.select('uid', 'login').where({ uid }).first()
      }
    }

    class MissingKeyService {
      findById(uid: string) {
        return db.orm.identity.Member.select('uid', 'login').where({ uid }).first()
      }
    }

    class MismatchedTokensService {
      accessTokens = new PrismaAccessTokensProvider({
        db,
        tokens: (client) => client.orm.identity.ApiKey,
        identifierKey: 'uid',
      })

      findById(id: number) {
        return db.orm.public.User.where({ id }).first()
      }
    }

    const web = sessionGuard({
      useRememberMeTokens: true,
      provider: sessionUserProvider({
        service: async () => ({ default: FullAuthService }),
      }),
    })

    const api = tokensGuard({
      provider: tokensUserProvider({
        service: async () => ({ default: FullAuthService }),
      }),
    })

    const pat = tokensGuard({
      provider: tokensUserProvider({
        service: async () => ({ default: FullAuthService }),
        tokens: (service) => service.personalTokens,
      }),
    })

    const merchant = sessionGuard({
      useRememberMeTokens: true,
      provider: sessionUserProvider({
        service: async () => ({ default: MemberAuthService }),
      }),
    })

    const sessionNoTokens = sessionGuard({
      useRememberMeTokens: false,
      provider: sessionUserProvider({
        service: async () => ({ default: SessionOnlyService }),
      }),
    })

    expectTypeOf(web).toBeObject()
    expectTypeOf(api).toBeObject()
    expectTypeOf(pat).toBeObject()
    expectTypeOf(merchant).toBeObject()
    expectTypeOf(sessionNoTokens).toBeObject()

    // Reject useRememberMeTokens: true when service lacks rememberMeTokens
    sessionGuard({
      useRememberMeTokens: true,
      // @ts-expect-error SessionOnlyService does not expose rememberMeTokens
      provider: sessionUserProvider({
        service: async () => ({ default: SessionOnlyService }),
      }),
    })

    // Reject tokensUserProvider when service lacks accessTokens
    // @ts-expect-error SessionOnlyService does not expose accessTokens
    tokensUserProvider({
      service: async () => ({ default: SessionOnlyService }),
    })

    // Reject tokensUserProvider when accessTokens user ID type mismatches findById user type
    // @ts-expect-error MismatchedTokensService uses UUID ApiKey tokens for numeric User
    tokensUserProvider({
      service: async () => ({ default: MismatchedTokensService }),
    })

    // Reject basicAuthUserProvider when service lacks verifyCredentials
    basicAuthUserProvider({
      // @ts-expect-error SessionOnlyService does not implement verifyCredentials
      service: async () => ({ default: SessionOnlyService }),
    })

    // Reject user without `id` when service defines neither identifierKey nor getId
    // @ts-expect-error Member lacks `id` and service defines neither identifierKey nor getId
    sessionUserProvider({
      service: async () => ({ default: MissingKeyService }),
    })
  })
})
