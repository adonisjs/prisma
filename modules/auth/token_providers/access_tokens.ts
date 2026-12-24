/*
 * @adonisjs/prisma
 *
 * (c) AdonisJS
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import { AccessToken } from '@adonisjs/auth/access_tokens'
import type { Secret } from '@adonisjs/core/helpers'
import { InvalidArgumentsException } from '@adonisjs/core/exceptions'

import debug from '../../../src/debug.ts'
import { resolveDbClient } from '../../../src/helpers.ts'
import type { PrimaryKey, PrismaClientLike, PrismaQueryClientLike } from '../../../src/types.ts'
import { extractUserId, parseIdentifierByCodec, resolveCollectionPkCodec } from '../helpers.ts'
import type {
  AccessTokenCollection,
  AccessTokenRow,
  PrismaAccessTokensProviderContract,
  PrismaAccessTokensProviderOptions,
  TokenIdentifier,
} from '../types.ts'

/**
 * PrismaAccessTokensProvider persists and verifies opaque access tokens
 * using a Prisma 8 SQL collection.
 *
 * @example
 * const accessTokens = new PrismaAccessTokensProvider({
 *   db,
 *   tokens: (client) => client.orm.public.AccessToken,
 *   prefix: 'oat_',
 *   expiresIn: '30 days',
 * })
 */
export class PrismaAccessTokensProvider<
  Orm = any,
  UserId extends PrimaryKey = any,
  TokenId extends PrimaryKey = any,
  IdKey extends string = 'id',
  User extends object = Record<IdKey, UserId>,
> implements PrismaAccessTokensProviderContract<User> {
  /**
   * Cached Prisma client instance
   */
  #db?: PrismaClientLike<Orm>

  /**
   * Cached primary key codec ID read from the Prisma contract
   */
  #pkCodecId?: string
  #pkCodecResolved = false

  /**
   * A unique type for the token bucket inside the storage layer.
   * Defaults to `"auth_token"`.
   */
  protected type: string

  /**
   * Public prefix prepended to issued bearer token values.
   * Defaults to `"oat_"`.
   */
  protected prefix: string

  /**
   * Length of the cryptographically secure random token secret.
   * Defaults to 40.
   */
  protected tokenSecretLength: number

  /**
   * Creates a new PrismaAccessTokensProvider instance
   *
   * @param options - Configuration options for the provider
   *
   * @throws {InvalidArgumentsException} When the token prefix contains invalid characters
   */
  constructor(
    protected options: PrismaAccessTokensProviderOptions<User, UserId, Orm, TokenId, IdKey>
  ) {
    this.type = options.type || 'auth_token'
    this.prefix = options.prefix || 'oat_'
    this.tokenSecretLength = options.tokenSecretLength || 40

    if (!/^[a-zA-Z0-9_-]+$/.test(this.prefix)) {
      throw new InvalidArgumentsException(
        `Invalid access token prefix "${this.prefix}". Prefix must contain only alphanumeric characters, hyphens, or underscores`
      )
    }
  }

  /**
   * Resolves and caches the Prisma client instance
   */
  protected async getDb(): Promise<PrismaClientLike<Orm>> {
    if (this.#db && !('hot' in import.meta)) {
      return this.#db
    }

    this.#db = await resolveDbClient(this.options.db)
    return this.#db
  }

  /**
   * Returns the Prisma token collection for the active client or transaction
   */
  protected async getTokensCollection(
    client?: PrismaQueryClientLike<Orm>
  ): Promise<AccessTokenCollection<UserId, TokenId>> {
    const db = client ?? (await this.getDb())
    return this.options.tokens(db)
  }

  /**
   * Extracts and validates the primary key of a user record
   */
  protected getUserId(user: User): UserId {
    return extractUserId<User, UserId>(user, {
      identifierKey: this.options.identifierKey,
      getId: this.options.getId,
      context: 'managing access tokens',
    })
  }

  /**
   * Parses a raw token identifier into the typed key expected by the Prisma collection
   */
  protected parseTokenId(
    identifier: TokenIdentifier,
    collection: AccessTokenCollection<UserId, TokenId>
  ): TokenId | null {
    if (this.options.parseTokenId) {
      return this.options.parseTokenId(identifier)
    }

    if (!this.#pkCodecResolved) {
      this.#pkCodecId = resolveCollectionPkCodec(collection)
      this.#pkCodecResolved = true
    }

    return parseIdentifierByCodec(identifier, this.#pkCodecId) as TokenId | null
  }

  /**
   * Converts a Prisma token row into an `@adonisjs/auth` `AccessToken` instance
   */
  protected dbRowToAccessToken(
    row: AccessTokenRow<UserId, TokenId>,
    secret?: Secret<string>
  ): AccessToken {
    return new AccessToken({
      identifier: row.id,
      tokenableId: row.tokenableId,
      type: row.type,
      name: row.name,
      hash: row.hash,
      abilities: JSON.parse(row.abilities),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      lastUsedAt: row.lastUsedAt,
      expiresAt: row.expiresAt,
      prefix: this.prefix,
      secret,
    })
  }

  /**
   * Decodes and verifies a bearer token secret and expiry before mutating the row
   */
  async #findVerifiedToken(tokenValue: Secret<string>) {
    const decoded = AccessToken.decode(this.prefix, tokenValue.release())
    if (!decoded) {
      return null
    }

    const tokens = await this.getTokensCollection()
    const id = this.parseTokenId(decoded.identifier, tokens)
    if (id === null) {
      return null
    }

    const row = await tokens.where({ id, type: this.type }).first()
    if (!row) {
      return null
    }

    const token = this.dbRowToAccessToken(row)
    if (!token.verify(decoded.secret) || token.isExpired()) {
      return null
    }

    return { row, tokens }
  }

  /**
   * Creates a new access token for a user.
   * Only the returned token instance contains the plaintext `value`.
   *
   * @param user - The user record that owns the token
   * @param abilities - Array of abilities granted to the token
   * @param options - Optional token name and expiration override
   */
  async create(
    user: User,
    abilities: string[] = ['*'],
    options?: {
      name?: string
      expiresIn?: string | number
    }
  ): Promise<AccessToken> {
    const tokenableId = this.getUserId(user)
    const transientToken = AccessToken.createTransientToken(
      tokenableId,
      this.tokenSecretLength,
      options?.expiresIn ?? this.options.expiresIn
    )

    const now = new Date()
    const tokens = await this.getTokensCollection()
    debug('creating access token of type "%s" for user %s', this.type, tokenableId)

    const row = await tokens.create({
      tokenableId,
      type: this.type,
      name: options?.name ?? null,
      hash: transientToken.hash,
      abilities: JSON.stringify(abilities),
      createdAt: now,
      updatedAt: now,
      lastUsedAt: null,
      expiresAt: transientToken.expiresAt ?? null,
    })

    return this.dbRowToAccessToken(row, transientToken.secret)
  }

  /**
   * Finds a token belonging to the given user by its identifier
   *
   * @param user - The user record that owns the token
   * @param identifier - The token identifier
   */
  async find(user: User, identifier: TokenIdentifier): Promise<AccessToken | null> {
    const tokenableId = this.getUserId(user)
    const tokens = await this.getTokensCollection()
    const id = this.parseTokenId(identifier, tokens)
    if (id === null) {
      return null
    }

    const row = await tokens.where({ id, type: this.type, tokenableId }).first()
    if (!row) {
      return null
    }

    return this.dbRowToAccessToken(row)
  }

  /**
   * Returns all tokens of this type belonging to the user, ordered by
   * most recently used first (nulls last), then by descending identifier.
   *
   * @param user - The user record to list tokens for
   */
  async all(user: User): Promise<AccessToken[]> {
    const tokenableId = this.getUserId(user)
    const tokens = await this.getTokensCollection()
    const rows = await tokens
      .where({ tokenableId, type: this.type })
      .orderBy([(row) => row.lastUsedAt.desc({ nulls: 'last' }), (row) => row.id.desc()])
      .all()

    return rows.map((row) => this.dbRowToAccessToken(row))
  }

  /**
   * Deletes a token by identifier when it belongs to the given user
   *
   * @param user - The user record that owns the token
   * @param identifier - The token identifier to delete
   */
  async delete(user: User, identifier: TokenIdentifier): Promise<number> {
    const tokenableId = this.getUserId(user)
    const tokens = await this.getTokensCollection()
    const id = this.parseTokenId(identifier, tokens)
    if (id === null) {
      return 0
    }

    return tokens.where({ id, type: this.type, tokenableId }).deleteAndCount()
  }

  /**
   * Deletes all tokens of this type belonging to the given user
   *
   * @param user - The user record whose tokens should be revoked
   */
  async deleteAll(user: User): Promise<number> {
    const tokenableId = this.getUserId(user)
    const tokens = await this.getTokensCollection()
    return tokens.where({ tokenableId, type: this.type }).deleteAndCount()
  }

  /**
   * Verifies a publicly shared bearer token, updates its `lastUsedAt` timestamp,
   * and returns the matching `AccessToken` instance or `null`.
   *
   * @param tokenValue - The bearer token secret to verify
   */
  async verify(tokenValue: Secret<string>): Promise<AccessToken | null> {
    const verified = await this.#findVerifiedToken(tokenValue)
    if (!verified) {
      return null
    }

    const { row, tokens } = verified
    const updated = await tokens
      .where({ id: row.id, type: this.type, hash: row.hash })
      .updateFirst({ lastUsedAt: new Date() })

    if (!updated) {
      return null
    }

    return this.dbRowToAccessToken(updated)
  }

  /**
   * Invalidates a publicly shared bearer token by deleting its backing record.
   *
   * @param tokenValue - The bearer token secret to revoke
   */
  async invalidate(tokenValue: Secret<string>): Promise<boolean> {
    const verified = await this.#findVerifiedToken(tokenValue)
    if (!verified) {
      return false
    }

    const { row, tokens } = verified
    const deleted = await tokens
      .where({ id: row.id, type: this.type, hash: row.hash })
      .deleteAndCount()

    return deleted > 0
  }
}
