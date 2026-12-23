/*
 * @adonisjs/prisma
 *
 * (c) AdonisJS
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import type { Secret } from '@adonisjs/core/helpers'
import { RuntimeException } from '@adonisjs/core/exceptions'
import type { ApplicationService } from '@adonisjs/core/types'
import type { RememberMeToken } from '@adonisjs/auth/session'
import type {
  SessionGuardUser,
  SessionUserProviderContract,
  SessionWithTokensUserProviderContract,
} from '@adonisjs/auth/types/session'

import { BasePrismaUserProvider } from './base.ts'
import type {
  InferAuthServiceUser,
  PrismaRememberMeTokensProviderContract,
  SessionAuthServiceContract,
  SessionPrismaUserProviderOptions,
  TokenIdentifier,
} from '../types.ts'

/**
 * Session user provider backed by an application Prisma auth service.
 * Use this when remember-me tokens are disabled.
 */
export class SessionPrismaUserProvider<
  Service extends SessionAuthServiceContract<any, any>,
  User extends object = InferAuthServiceUser<Service>,
>
  extends BasePrismaUserProvider<Service, User>
  implements SessionUserProviderContract<User>
{
  constructor(
    protected options: SessionPrismaUserProviderOptions<Service>,
    app?: ApplicationService
  ) {
    super(options.service, app)
  }

  /**
   * Finds a user by their identifier using the application's auth service
   *
   * @param identifier - The user identifier stored in the session or token
   */
  async findById(identifier: TokenIdentifier): Promise<SessionGuardUser<User> | null> {
    const service = await this.getService()
    if (typeof service.findById !== 'function') {
      throw new RuntimeException(
        'Cannot find user by id. Make sure the auth service defines a "findById" method'
      )
    }

    const parsedId = service.parseId ? service.parseId(identifier) : identifier
    if (parsedId === null) {
      return null
    }

    const user = await service.findById(parsedId)
    if (!user) {
      return null
    }

    return this.createUserForGuard(user)
  }
}

/**
 * Session user provider with remember-me token support backed by an
 * application Prisma auth service.
 */
export class SessionWithTokensPrismaUserProvider<
  Service extends SessionAuthServiceContract<any, any>,
  User extends object = InferAuthServiceUser<Service>,
>
  extends SessionPrismaUserProvider<Service, User>
  implements SessionWithTokensUserProviderContract<User>
{
  /**
   * Resolves the remember-me token provider from the application auth service
   */
  protected async getTokensProvider(): Promise<PrismaRememberMeTokensProviderContract<User>> {
    const service = await this.getService()
    const tokensProvider = this.options.tokens
      ? this.options.tokens(service)
      : service.rememberMeTokens

    if (!tokensProvider) {
      throw new RuntimeException(
        'Cannot manage remember me tokens. Make sure the auth service exposes a "rememberMeTokens" provider or configure the "tokens" selector'
      )
    }

    return tokensProvider as PrismaRememberMeTokensProviderContract<User>
  }

  /**
   * Creates a remember-me token for a given user
   */
  async createRememberToken(user: User, expiresIn: string | number): Promise<RememberMeToken> {
    const tokensProvider = await this.getTokensProvider()
    return tokensProvider.create(user, expiresIn)
  }

  /**
   * Verifies a remember-me token by its publicly shared cookie value
   */
  async verifyRememberToken(tokenValue: Secret<string>): Promise<RememberMeToken | null> {
    const tokensProvider = await this.getTokensProvider()
    return tokensProvider.verify(tokenValue)
  }

  /**
   * Atomically recycles a remember-me token by its identifier
   */
  async recycleRememberToken(
    user: User,
    tokenIdentifier: TokenIdentifier,
    expiresIn: string | number
  ): Promise<RememberMeToken> {
    const tokensProvider = await this.getTokensProvider()
    return tokensProvider.recycle(user, tokenIdentifier, expiresIn)
  }

  /**
   * Deletes a remember-me token for a user by its identifier.
   * Matches the method name in `@adonisjs/auth`'s session guard contract.
   */
  async deleteRemeberToken(user: User, tokenIdentifier: TokenIdentifier): Promise<number> {
    const tokensProvider = await this.getTokensProvider()
    return tokensProvider.delete(user, tokenIdentifier)
  }
}
