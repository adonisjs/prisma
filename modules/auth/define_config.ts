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

import {
  type SessionPrismaUserProvider,
  SessionWithTokensPrismaUserProvider,
} from './user_providers/session.ts'
import { AccessTokensPrismaUserProvider } from './user_providers/access_tokens.ts'
import { BasicAuthPrismaUserProvider } from './user_providers/basic_auth.ts'
import type {
  AssertAuthServiceUserIdentity,
  AuthServiceLoader,
  BasicAuthServiceContract,
  InferAuthServiceUser,
  PrismaAccessTokensProviderContract,
  PrismaRememberMeTokensProviderContract,
  SessionAuthServiceContract,
} from './types.ts'

/**
 * Configures a session user provider backed by an application Prisma auth service.
 *
 * When the service exposes `rememberMeTokens` (or a `tokens` selector is given),
 * the returned provider satisfies `sessionGuard({ useRememberMeTokens: true })`.
 * Otherwise it satisfies `sessionGuard({ useRememberMeTokens: false })` only.
 *
 * @example
 * sessionGuard({
 *   useRememberMeTokens: true,
 *   provider: sessionUserProvider({
 *     service: () => import('#services/auth_service'),
 *   }),
 * })
 */
export function sessionUserProvider<
  Service extends SessionAuthServiceContract<any, any>,
  User extends object = AssertAuthServiceUserIdentity<Service, InferAuthServiceUser<Service>>,
>(
  config: [User] extends [never]
    ? never
    : {
        service: AuthServiceLoader<Service>
        tokens: (service: Service) => PrismaRememberMeTokensProviderContract<User>
      }
): ConfigProvider<SessionWithTokensPrismaUserProvider<Service, User>>
export function sessionUserProvider<
  Service extends SessionAuthServiceContract<any, any>,
  User extends object = AssertAuthServiceUserIdentity<Service, InferAuthServiceUser<Service>>,
>(
  config: [User] extends [never]
    ? never
    : {
        service: AuthServiceLoader<Service>
        tokens?: never
      }
): ConfigProvider<
  Service extends { rememberMeTokens: PrismaRememberMeTokensProviderContract<User> }
    ? SessionWithTokensPrismaUserProvider<Service, User>
    : SessionPrismaUserProvider<Service, User>
>
export function sessionUserProvider<
  Service extends SessionAuthServiceContract<any, any>,
  User extends object = AssertAuthServiceUserIdentity<Service, InferAuthServiceUser<Service>>,
>(config: {
  service: AuthServiceLoader<Service>
  tokens?: (service: Service) => PrismaRememberMeTokensProviderContract<User>
}): ConfigProvider<
  SessionPrismaUserProvider<Service, User> | SessionWithTokensPrismaUserProvider<Service, User>
> {
  return configProvider.create(async (app) => {
    return new SessionWithTokensPrismaUserProvider<Service, User>(config, app)
  })
}

/**
 * Configures an access tokens user provider backed by an application Prisma auth service.
 *
 * @example
 * tokensGuard({
 *   provider: tokensUserProvider({
 *     service: () => import('#services/auth_service'),
 *   }),
 * })
 */
export function tokensUserProvider<
  Service extends SessionAuthServiceContract<any, any>,
  User extends object = AssertAuthServiceUserIdentity<Service, InferAuthServiceUser<Service>>,
>(
  config: [User] extends [never]
    ? never
    : {
        service: AuthServiceLoader<Service>
        tokens: (service: Service) => PrismaAccessTokensProviderContract<User>
      }
): ConfigProvider<AccessTokensPrismaUserProvider<Service, User>>
export function tokensUserProvider<
  Service extends SessionAuthServiceContract<any, any>,
  User extends object = AssertAuthServiceUserIdentity<Service, InferAuthServiceUser<Service>>,
>(
  config: [User] extends [never]
    ? never
    : Service extends { accessTokens: PrismaAccessTokensProviderContract<User> }
      ? {
          service: AuthServiceLoader<Service>
          tokens?: never
        }
      : never
): ConfigProvider<AccessTokensPrismaUserProvider<Service, User>>
export function tokensUserProvider<
  Service extends SessionAuthServiceContract<any, any>,
  User extends object = AssertAuthServiceUserIdentity<Service, InferAuthServiceUser<Service>>,
>(config: {
  service: AuthServiceLoader<Service>
  tokens?: (service: Service) => PrismaAccessTokensProviderContract<User>
}): ConfigProvider<AccessTokensPrismaUserProvider<Service, User>> {
  return configProvider.create(async (app) => {
    return new AccessTokensPrismaUserProvider<Service, User>(config, app)
  })
}

/**
 * Configures an HTTP Basic auth user provider backed by an application Prisma auth service.
 *
 * @example
 * basicAuthGuard({
 *   provider: basicAuthUserProvider({
 *     service: () => import('#services/auth_service'),
 *   }),
 * })
 */
export function basicAuthUserProvider<
  Service extends BasicAuthServiceContract<any, any>,
  User extends object = AssertAuthServiceUserIdentity<Service, InferAuthServiceUser<Service>>,
>(
  config: [User] extends [never]
    ? never
    : {
        service: AuthServiceLoader<Service>
      }
): ConfigProvider<BasicAuthPrismaUserProvider<Service, User>> {
  return configProvider.create(async (app) => {
    return new BasicAuthPrismaUserProvider<Service, User>(config, app)
  })
}
