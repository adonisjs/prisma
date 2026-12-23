/*
 * @adonisjs/prisma
 *
 * (c) AdonisJS
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import type { Secret } from '@adonisjs/core/helpers'
import type { AccessToken } from '@adonisjs/auth/access_tokens'
import type { RememberMeToken } from '@adonisjs/auth/session'
import type {
  PrimaryKey,
  PrismaClientLike,
  PrismaDbLoader,
  PrismaQueryClientLike,
} from '../../src/types.ts'

export type { PrimaryKey, PrismaClientLike, PrismaDbLoader, PrismaQueryClientLike }

/**
 * Identifier type passed by `@adonisjs/auth` guards and token decoders
 */
export type TokenIdentifier = string | number | BigInt

/**
 * Function that parses a raw auth identifier into the typed primary key
 * expected by the Prisma collection, or returns null when malformed.
 */
export type TokenIdParser<TokenId extends PrimaryKey> = (
  identifier: TokenIdentifier
) => TokenId | null

/**
 * Expected logical fields on a Prisma remember-me token model.
 * Use Prisma's `@map` / `@@map` attributes for custom column or table names.
 */
export type RememberMeTokenRow<
  UserId extends PrimaryKey = PrimaryKey,
  TokenId extends PrimaryKey = PrimaryKey,
> = {
  id: TokenId
  tokenableId: UserId
  hash: string
  createdAt: Date
  updatedAt: Date
  expiresAt: Date
}

/**
 * Expected logical fields on a Prisma access token model.
 * Use Prisma's `@map` / `@@map` attributes for custom column or table names.
 */
export type AccessTokenRow<
  UserId extends PrimaryKey = PrimaryKey,
  TokenId extends PrimaryKey = PrimaryKey,
> = {
  id: TokenId
  tokenableId: UserId
  type: string
  name: string | null
  hash: string
  abilities: string
  createdAt: Date
  updatedAt: Date
  lastUsedAt: Date | null
  expiresAt: Date | null
}

type OrderableField = {
  asc(options?: { nulls?: 'first' | 'last' }): any
  desc(options?: { nulls?: 'first' | 'last' }): any
}

type TokenFilter<UserId, TokenId> =
  { id: TokenId; tokenableId?: UserId } | { id?: TokenId; tokenableId: UserId }

/**
 * Minimal Prisma 8 SQL ORM collection shape for remember-me tokens
 */
export type RememberMeTokenCollection<UserId extends PrimaryKey, TokenId extends PrimaryKey> = {
  create(
    data: Omit<RememberMeTokenRow<NoInfer<UserId>, NoInfer<TokenId>>, 'id'>
  ): Promise<RememberMeTokenRow<UserId, TokenId>>
  where(filter: TokenFilter<NoInfer<UserId>, NoInfer<TokenId>>): {
    first(): Promise<RememberMeTokenRow<UserId, TokenId> | null>
    all(): PromiseLike<RememberMeTokenRow<UserId, TokenId>[]>
    deleteAndCount(): Promise<number>
    orderBy(
      selection:
        | ((row: { id: OrderableField; createdAt: OrderableField }) => any)
        | ReadonlyArray<(row: { id: OrderableField; createdAt: OrderableField }) => any>
    ): {
      all(): PromiseLike<RememberMeTokenRow<UserId, TokenId>[]>
    }
  }
}

/**
 * Minimal Prisma 8 SQL ORM collection shape for access tokens
 */
export type AccessTokenCollection<UserId extends PrimaryKey, TokenId extends PrimaryKey> = {
  create(
    data: Omit<AccessTokenRow<NoInfer<UserId>, NoInfer<TokenId>>, 'id'>
  ): Promise<AccessTokenRow<UserId, TokenId>>
  where(filter: TokenFilter<NoInfer<UserId>, NoInfer<TokenId>> & { type: string; hash?: string }): {
    first(): Promise<AccessTokenRow<UserId, TokenId> | null>
    all(): PromiseLike<AccessTokenRow<UserId, TokenId>[]>
    deleteAndCount(): Promise<number>
    updateFirst(data: { lastUsedAt: Date }): Promise<AccessTokenRow<UserId, TokenId> | null>
    orderBy(
      selection:
        | ((row: {
            id: OrderableField
            lastUsedAt: OrderableField
            createdAt: OrderableField
          }) => any)
        | ReadonlyArray<
            (row: {
              id: OrderableField
              lastUsedAt: OrderableField
              createdAt: OrderableField
            }) => any
          >
    ): {
      all(): PromiseLike<AccessTokenRow<UserId, TokenId>[]>
    }
  }
}

/**
 * Contract implemented by a Prisma remember-me token provider
 */
export interface PrismaRememberMeTokensProviderContract<User> {
  create(user: User, expiresIn: string | number): Promise<RememberMeToken>
  verify(tokenValue: Secret<string>): Promise<RememberMeToken | null>
  find(user: User, identifier: TokenIdentifier): Promise<RememberMeToken | null>
  all(user: User): Promise<RememberMeToken[]>
  delete(user: User, identifier: TokenIdentifier): Promise<number>
  recycle(
    user: User,
    identifier: TokenIdentifier,
    expiresIn: string | number
  ): Promise<RememberMeToken>
}

/**
 * Contract implemented by a Prisma access token provider
 */
export interface PrismaAccessTokensProviderContract<User> {
  create(
    user: User,
    abilities?: string[],
    options?: {
      name?: string
      expiresIn?: string | number
    }
  ): Promise<AccessToken>
  verify(tokenValue: Secret<string>): Promise<AccessToken | null>
  invalidate(tokenValue: Secret<string>): Promise<boolean>
  find(user: User, identifier: TokenIdentifier): Promise<AccessToken | null>
  all(user: User): Promise<AccessToken[]>
  delete(user: User, identifier: TokenIdentifier): Promise<number>
  deleteAll(user: User): Promise<number>
}

/**
 * Shared options for configuring user identifier extraction on token providers
 */
export type TokenProviderUserKeyOptions<
  User extends object,
  UserId extends PrimaryKey,
  IdKey extends string = 'id',
> =
  | {
      /**
       * Property name on the user object holding the primary key.
       * Defaults to `"id"`.
       */
      identifierKey?: IdKey
      getId?: never
    }
  | {
      identifierKey?: never
      /**
       * Custom callback to read the primary key from a user record.
       */
      getId: (user: User) => NoInfer<UserId>
    }

/**
 * Options accepted by `PrismaRememberMeTokensProvider`
 */
export type PrismaRememberMeTokensProviderOptions<
  User extends object,
  UserId extends PrimaryKey,
  Orm,
  TokenId extends PrimaryKey,
  IdKey extends string = 'id',
> = {
  /**
   * Prisma 8 SQL client instance or lazy module loader (`() => import('#prisma/db')`).
   */
  db: PrismaDbLoader<PrismaClientLike<Orm>>

  /**
   * Callback selecting the remember-me token collection from the client or transaction.
   */
  tokens: (db: PrismaQueryClientLike<Orm>) => RememberMeTokenCollection<UserId, TokenId>

  /**
   * Length of the cryptographically secure random token secret.
   * Defaults to 40.
   */
  tokenSecretLength?: number

  /**
   * Optional custom parser for decoded token identifiers.
   * When omitted, the primary key codec from the Prisma contract is used automatically.
   */
  parseTokenId?: TokenIdParser<TokenId>
} & TokenProviderUserKeyOptions<User, UserId, IdKey>

/**
 * Options accepted by `PrismaAccessTokensProvider`
 */
export type PrismaAccessTokensProviderOptions<
  User extends object,
  UserId extends PrimaryKey,
  Orm,
  TokenId extends PrimaryKey,
  IdKey extends string = 'id',
> = {
  /**
   * Prisma 8 SQL client instance or lazy module loader (`() => import('#prisma/db')`).
   */
  db: PrismaDbLoader<PrismaClientLike<Orm>>

  /**
   * Callback selecting the access token collection from the client.
   */
  tokens: (db: PrismaQueryClientLike<Orm>) => AccessTokenCollection<UserId, TokenId>

  /**
   * Default token expiration duration (e.g. `'30 days'` or seconds).
   * By default tokens do not expire.
   */
  expiresIn?: string | number

  /**
   * Length of the cryptographically secure random token secret.
   * Defaults to 40.
   */
  tokenSecretLength?: number

  /**
   * Unique bucket name stored in the `type` column.
   * Defaults to `'auth_token'`.
   */
  type?: string

  /**
   * Public prefix prepended to issued bearer tokens.
   * Defaults to `'oat_'`.
   */
  prefix?: string

  /**
   * Optional custom parser for decoded token identifiers.
   * When omitted, the primary key codec from the Prisma contract is used automatically.
   */
  parseTokenId?: TokenIdParser<TokenId>
} & TokenProviderUserKeyOptions<User, UserId, IdKey>

/**
 * Optional identifier hooks a Prisma auth service can implement when
 * the user record does not use a top-level `id` property.
 */
export type AuthServiceIdentityHooks<User, UserId extends PrimaryKey = PrimaryKey> = {
  /**
   * Property name holding the user primary key. Defaults to `'id'`.
   */
  identifierKey?: keyof User

  /**
   * Custom method to extract the primary key from a user record.
   */
  getId?: (user: User) => UserId

  /**
   * Optional parser for incoming auth identifiers before calling `findById`.
   */
  parseId?: (identifier: TokenIdentifier) => UserId | null
}

/**
 * Contract for an application service used with `sessionUserProvider`
 * when remember-me tokens are disabled.
 */
export interface SessionAuthServiceContract<
  User extends object = any,
  UserId extends PrimaryKey = any,
> extends AuthServiceIdentityHooks<User, UserId> {
  findById(id: UserId): Promise<User | null>
  rememberMeTokens?: PrismaRememberMeTokensProviderContract<User>
}

/**
 * Contract for an application service used with `sessionUserProvider`
 * when remember-me tokens are enabled.
 */
export interface SessionWithTokensAuthServiceContract<
  User extends object = any,
  UserId extends PrimaryKey = any,
> extends SessionAuthServiceContract<User, UserId> {
  rememberMeTokens: PrismaRememberMeTokensProviderContract<User>
}

/**
 * Contract for an application service used with `tokensUserProvider`.
 */
export interface AccessTokensAuthServiceContract<
  User extends object = any,
  UserId extends PrimaryKey = any,
> extends AuthServiceIdentityHooks<User, UserId> {
  findById(id: UserId): Promise<User | null>
  accessTokens: PrismaAccessTokensProviderContract<User>
}

/**
 * Contract for an application service used with `basicAuthUserProvider`.
 */
export interface BasicAuthServiceContract<
  User extends object = any,
  UserId extends PrimaryKey = any,
> extends AuthServiceIdentityHooks<User, UserId> {
  verifyCredentials(uid: string, password: string): Promise<User | null>
}

/**
 * Module export shapes accepted by `service: () => import('#services/auth_service')`.
 * Supports either a default-exported class (instantiated via the IoC container)
 * or a default-exported service instance.
 */
export type AuthServiceModule<Service> =
  { default: new (...args: any[]) => Service } | { default: Service }

/**
 * Lazy loader for an auth service module
 */
export type AuthServiceLoader<Service> = () => Promise<AuthServiceModule<Service>>

/**
 * Extracts the resolved user type from an auth service's `findById` or `verifyCredentials` method
 */
export type InferAuthServiceUser<Service> = Service extends {
  findById(id: any): Promise<infer User | null>
}
  ? NonNullable<User>
  : Service extends { verifyCredentials(uid: string, password: string): Promise<infer User | null> }
    ? NonNullable<User>
    : never

/**
 * Ensures the user type exposes a valid primary key either via `id`,
 * `service.identifierKey`, or `service.getId`.
 */
export type AssertAuthServiceUserIdentity<Service, User> = Service extends {
  getId(user: any): PrimaryKey
}
  ? User
  : Service extends { identifierKey: infer Key extends keyof User }
    ? User[Key] extends PrimaryKey
      ? User
      : never
    : User extends { id: PrimaryKey }
      ? User
      : never

/**
 * Options accepted by `sessionUserProvider`
 */
export type SessionPrismaUserProviderOptions<Service extends SessionAuthServiceContract<any, any>> =
  {
    /**
     * Lazy import of the application auth service (e.g. `() => import('#services/auth_service')`).
     */
    service: AuthServiceLoader<Service>

    /**
     * Optional selector when a service exposes multiple remember-me token providers.
     * Defaults to `service.rememberMeTokens`.
     */
    tokens?: (
      service: Service
    ) => PrismaRememberMeTokensProviderContract<InferAuthServiceUser<Service>>
  }

/**
 * Options accepted by `tokensUserProvider`
 */
export type AccessTokensPrismaUserProviderOptions<
  Service extends SessionAuthServiceContract<any, any>,
> = {
  /**
   * Lazy import of the application auth service (e.g. `() => import('#services/auth_service')`).
   */
  service: AuthServiceLoader<Service>

  /**
   * Optional selector when a service exposes multiple access token providers.
   * Defaults to `service.accessTokens`.
   */
  tokens?: (service: Service) => PrismaAccessTokensProviderContract<InferAuthServiceUser<Service>>
}

/**
 * Options accepted by `basicAuthUserProvider`
 */
export type BasicAuthPrismaUserProviderOptions<Service extends BasicAuthServiceContract<any, any>> =
  {
    /**
     * Lazy import of the application auth service (e.g. `() => import('#services/auth_service')`).
     */
    service: AuthServiceLoader<Service>
  }
