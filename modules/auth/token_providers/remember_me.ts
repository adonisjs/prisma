/*
 * @adonisjs/prisma
 *
 * (c) AdonisJS
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import { errors } from '@adonisjs/auth'
import { RememberMeToken } from '@adonisjs/auth/session'
import type { Secret } from '@adonisjs/core/helpers'

import debug from '../../../src/debug.ts'
import { resolveDbClient } from '../../../src/helpers.ts'
import type { PrimaryKey, PrismaClientLike, PrismaQueryClientLike } from '../../../src/types.ts'
import { extractUserId, parseIdentifierByCodec, resolveCollectionPkCodec } from '../helpers.ts'
import type {
  PrismaRememberMeTokensProviderContract,
  PrismaRememberMeTokensProviderOptions,
  RememberMeTokenCollection,
  RememberMeTokenRow,
  TokenIdentifier,
} from '../types.ts'

/**
 * PrismaRememberMeTokensProvider persists, verifies, and atomically recycles
 * remember-me tokens using a Prisma 8 SQL collection.
 *
 * @example
 * const rememberMeTokens = new PrismaRememberMeTokensProvider({
 *   db,
 *   tokens: (client) => client.orm.public.RememberMeToken,
 * })
 */
export class PrismaRememberMeTokensProvider<
  Orm = any,
  UserId extends PrimaryKey = any,
  TokenId extends PrimaryKey = any,
  IdKey extends string = 'id',
  User extends object = Record<IdKey, UserId>,
> implements PrismaRememberMeTokensProviderContract<User> {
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
   * Length of the cryptographically secure random token secret.
   * Defaults to 40.
   */
  protected tokenSecretLength: number

  /**
   * Creates a new PrismaRememberMeTokensProvider instance
   *
   * @param options - Configuration options for the provider
   */
  constructor(
    protected options: PrismaRememberMeTokensProviderOptions<User, UserId, Orm, TokenId, IdKey>
  ) {
    this.tokenSecretLength = options.tokenSecretLength || 40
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
  ): Promise<RememberMeTokenCollection<UserId, TokenId>> {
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
      context: 'managing remember me tokens',
    })
  }

  /**
   * Parses a raw token identifier into the typed key expected by the Prisma collection
   */
  protected parseTokenId(
    identifier: TokenIdentifier,
    collection: RememberMeTokenCollection<UserId, TokenId>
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
   * Converts a Prisma token row into an `@adonisjs/auth` `RememberMeToken` instance
   */
  protected dbRowToRememberMeToken(
    row: RememberMeTokenRow<UserId, TokenId>,
    secret?: Secret<string>
  ): RememberMeToken {
    return new RememberMeToken({
      identifier: row.id,
      tokenableId: row.tokenableId,
      hash: row.hash,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      expiresAt: row.expiresAt,
      secret,
    })
  }

  /**
   * Inserts a new remember-me token row on the given client or transaction
   */
  async #issueToken(
    client: PrismaQueryClientLike<Orm>,
    tokenableId: UserId,
    expiresIn: string | number
  ): Promise<RememberMeToken> {
    const transientToken = RememberMeToken.createTransientToken(
      tokenableId,
      this.tokenSecretLength,
      expiresIn
    )

    const now = new Date()
    const tokens = await this.getTokensCollection(client)
    debug('creating remember me token for user %s', tokenableId)

    const row = await tokens.create({
      tokenableId,
      hash: transientToken.hash,
      createdAt: now,
      updatedAt: now,
      expiresAt: transientToken.expiresAt,
    })

    return this.dbRowToRememberMeToken(row, transientToken.secret)
  }

  /**
   * Creates a remember-me token for a user.
   * Only the returned token instance contains the plaintext `value`.
   *
   * @param user - The user record to issue a token for
   * @param expiresIn - Token expiration duration (e.g. `'2 years'` or seconds)
   */
  async create(user: User, expiresIn: string | number): Promise<RememberMeToken> {
    const tokenableId = this.getUserId(user)
    const db = await this.getDb()
    return this.#issueToken(db, tokenableId, expiresIn)
  }

  /**
   * Finds a remember-me token belonging to the given user by its identifier
   *
   * @param user - The user record that owns the token
   * @param identifier - The token identifier
   */
  async find(user: User, identifier: TokenIdentifier): Promise<RememberMeToken | null> {
    const tokenableId = this.getUserId(user)
    const tokens = await this.getTokensCollection()
    const id = this.parseTokenId(identifier, tokens)
    if (id === null) {
      return null
    }

    const row = await tokens.where({ id, tokenableId }).first()
    if (!row) {
      return null
    }

    return this.dbRowToRememberMeToken(row)
  }

  /**
   * Returns all remember-me tokens belonging to the given user,
   * ordered by descending identifier.
   *
   * @param user - The user record to list tokens for
   */
  async all(user: User): Promise<RememberMeToken[]> {
    const tokenableId = this.getUserId(user)
    const tokens = await this.getTokensCollection()
    const rows = await tokens
      .where({ tokenableId })
      .orderBy((row) => row.id.desc())
      .all()

    return rows.map((row) => this.dbRowToRememberMeToken(row))
  }

  /**
   * Deletes a remember-me token by identifier when it belongs to the given user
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

    return tokens.where({ id, tokenableId }).deleteAndCount()
  }

  /**
   * Verifies a publicly shared remember-me token and returns the
   * `RememberMeToken` instance, or `null` when invalid or expired.
   *
   * @param tokenValue - The cookie token secret to verify
   */
  async verify(tokenValue: Secret<string>): Promise<RememberMeToken | null> {
    const decoded = RememberMeToken.decode(tokenValue.release())
    if (!decoded) {
      return null
    }

    const tokens = await this.getTokensCollection()
    const id = this.parseTokenId(decoded.identifier, tokens)
    if (id === null) {
      return null
    }

    const row = await tokens.where({ id }).first()
    if (!row) {
      return null
    }

    const token = this.dbRowToRememberMeToken(row)
    if (!token.verify(decoded.secret) || token.isExpired()) {
      return null
    }

    return token
  }

  /**
   * Atomically consumes an existing remember-me token and issues its
   * replacement inside a database transaction.
   *
   * @param user - The user record that owns the token
   * @param identifier - The identifier of the token being recycled
   * @param expiresIn - Expiration duration for the replacement token
   *
   * @throws {E_UNAUTHORIZED_ACCESS} When the token is malformed or already consumed
   */
  async recycle(
    user: User,
    identifier: TokenIdentifier,
    expiresIn: string | number
  ): Promise<RememberMeToken> {
    const tokenableId = this.getUserId(user)
    const db = await this.getDb()
    const collection = await this.getTokensCollection(db)
    const id = this.parseTokenId(identifier, collection)

    if (id === null) {
      throw new errors.E_UNAUTHORIZED_ACCESS('Invalid token', { guardDriverName: 'session' })
    }

    return db.transaction(async (tx) => {
      const txTokens = await this.getTokensCollection(tx)
      const deleted = await txTokens.where({ id, tokenableId }).deleteAndCount()
      if (!deleted) {
        throw new errors.E_UNAUTHORIZED_ACCESS('Invalid token', { guardDriverName: 'session' })
      }

      return this.#issueToken(tx, tokenableId, expiresIn)
    })
  }
}
