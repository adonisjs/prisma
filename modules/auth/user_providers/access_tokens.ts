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
import type { AccessToken } from '@adonisjs/auth/access_tokens'
import type {
  AccessTokensGuardUser,
  AccessTokensUserProviderContract,
} from '@adonisjs/auth/types/access_tokens'

import { BasePrismaUserProvider } from './base.ts'
import type {
  AccessTokensPrismaUserProviderOptions,
  InferAuthServiceUser,
  PrismaAccessTokensProviderContract,
  SessionAuthServiceContract,
  TokenIdentifier,
} from '../types.ts'

/**
 * Access tokens user provider backed by an application Prisma auth service.
 */
export class AccessTokensPrismaUserProvider<
  Service extends SessionAuthServiceContract<any, any>,
  User extends object = InferAuthServiceUser<Service>,
>
  extends BasePrismaUserProvider<Service, User>
  implements AccessTokensUserProviderContract<User>
{
  constructor(
    protected options: AccessTokensPrismaUserProviderOptions<Service>,
    app?: ApplicationService
  ) {
    super(options.service, app)
  }

  /**
   * Resolves the access tokens provider from the application auth service
   */
  protected async getTokensProvider(): Promise<PrismaAccessTokensProviderContract<User>> {
    const service = await this.getService()
    const tokensProvider = this.options.tokens
      ? this.options.tokens(service)
      : (service as { accessTokens?: PrismaAccessTokensProviderContract<User> }).accessTokens

    if (!tokensProvider) {
      throw new RuntimeException(
        'Cannot manage access tokens. Make sure the auth service exposes an "accessTokens" provider or configure the "tokens" selector'
      )
    }

    return tokensProvider as PrismaAccessTokensProviderContract<User>
  }

  /**
   * Finds a user by their identifier using the application's auth service
   *
   * @param identifier - The user identifier stored on the token
   */
  async findById(identifier: TokenIdentifier): Promise<AccessTokensGuardUser<User> | null> {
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

  /**
   * Creates an access token for a given user
   */
  async createToken(
    user: User,
    abilities?: string[],
    options?: {
      name?: string
      expiresIn?: string | number
    }
  ): Promise<AccessToken> {
    const tokensProvider = await this.getTokensProvider()
    return tokensProvider.create(user, abilities, options)
  }

  /**
   * Verifies a publicly shared bearer access token
   */
  async verifyToken(tokenValue: Secret<string>): Promise<AccessToken | null> {
    const tokensProvider = await this.getTokensProvider()
    return tokensProvider.verify(tokenValue)
  }

  /**
   * Invalidates a publicly shared bearer access token
   */
  async invalidateToken(tokenValue: Secret<string>): Promise<boolean> {
    const tokensProvider = await this.getTokensProvider()
    return tokensProvider.invalidate(tokenValue)
  }
}
