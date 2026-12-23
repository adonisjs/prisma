/*
 * @adonisjs/prisma
 *
 * (c) AdonisJS
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import { RuntimeException } from '@adonisjs/core/exceptions'
import type {
  PrimaryKey,
  PrismaClientLike,
  PrismaContractLike,
  PrismaDbLoader,
} from '../../src/types.ts'
import type { TokenIdentifier } from './types.ts'

const INT2_MIN = -32768
const INT2_MAX = 32767
const INT4_MIN = -2147483648
const INT4_MAX = 2147483647
const INT8_MIN = -9223372036854775808n
const INT8_MAX = 9223372036854775807n
const INTEGER_PATTERN = /^-?\d+$/
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Checks whether a value is a non-null plain object
 */
export function isObject(value: unknown): value is Record<string, any> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Resolves a Prisma client from either a direct client instance or a lazy
 * dynamic import (`() => import('#prisma/db')`).
 */
export async function resolveDbClient<Client extends PrismaClientLike<any>>(
  loader: PrismaDbLoader<Client>
): Promise<Client> {
  const loaded = typeof loader === 'function' ? await loader() : loader

  if (isObject(loaded)) {
    if ('orm' in loaded && typeof loaded.transaction === 'function') {
      return loaded as Client
    }
    if ('db' in loaded && isObject(loaded.db) && 'orm' in loaded.db) {
      return loaded.db as Client
    }
    if ('default' in loaded && isObject(loaded.default) && 'orm' in loaded.default) {
      return loaded.default as Client
    }
  }

  throw new RuntimeException(
    'Invalid Prisma client loader. Pass a Prisma client instance or a module exporting "db" or "default".'
  )
}

/**
 * Inspects a Prisma 8 SQL collection's contract metadata to determine
 * the codec ID of its primary key column.
 */
export function resolveCollectionPkCodec(collection: unknown): string | undefined {
  if (!isObject(collection)) {
    return undefined
  }

  const contract = collection.contract as PrismaContractLike | undefined
  const tableName = collection.tableName as string | undefined
  const namespaceId = collection.namespaceId as string | undefined
  const namespaces = contract?.storage?.namespaces

  if (!namespaces || !tableName) {
    return undefined
  }

  const table =
    (namespaceId !== undefined
      ? namespaces[namespaceId]?.entries?.table?.[tableName]
      : undefined) ??
    Object.values(namespaces)
      .map((ns) => ns?.entries?.table?.[tableName])
      .find(Boolean)

  if (!table?.columns) {
    return undefined
  }

  const pkColumn = table.primaryKey?.columns?.[0] ?? 'id'
  return table.columns[pkColumn]?.codecId
}

/**
 * Parses an auth token identifier (`string | number | BigInt`) into the
 * JavaScript type expected by a Prisma 8 SQL primary key codec.
 * Returns `null` when the identifier is malformed or out of range.
 */
export function parseIdentifierByCodec(
  value: TokenIdentifier,
  codecId?: string
): PrimaryKey | null {
  const text = String(value)
  if (text.length === 0) {
    return null
  }

  switch (codecId) {
    case 'pg/int2@1': {
      if (!INTEGER_PATTERN.test(text)) return null
      const parsed = Number(text)
      return Number.isSafeInteger(parsed) && parsed >= INT2_MIN && parsed <= INT2_MAX
        ? parsed
        : null
    }
    case 'pg/int4@1':
    case 'pg/int@1':
    case 'mysql/int@1':
    case 'sql/int@1': {
      if (!INTEGER_PATTERN.test(text)) return null
      const parsed = Number(text)
      return Number.isSafeInteger(parsed) && parsed >= INT4_MIN && parsed <= INT4_MAX
        ? parsed
        : null
    }
    case 'pg/int8number@1':
    case 'mysql/bigintnumber@1':
    case 'sqlite/bigintnumber@1':
    case 'sqlite/integer@1': {
      if (!INTEGER_PATTERN.test(text)) return null
      const parsed = Number(text)
      return Number.isSafeInteger(parsed) ? parsed : null
    }
    case 'pg/int8@1':
    case 'mysql/bigint@1':
    case 'sqlite/bigint@1': {
      if (!INTEGER_PATTERN.test(text)) return null
      const parsed = BigInt(text)
      return parsed >= INT8_MIN && parsed <= INT8_MAX ? parsed : null
    }
    case 'pg/unboundedint@1': {
      if (!INTEGER_PATTERN.test(text)) return null
      return BigInt(text)
    }
    case 'pg/uuid@1': {
      return UUID_PATTERN.test(text) ? text : null
    }
    default: {
      if (typeof value === 'number' || typeof value === 'bigint') {
        return value
      }
      return text
    }
  }
}

/**
 * Extracts and validates the primary key from a user record.
 */
export function extractUserId<User, UserId extends PrimaryKey>(
  user: User,
  options: {
    identifierKey?: string
    getId?: (user: User) => UserId
    context: string
  }
): UserId {
  if (!isObject(user)) {
    throw new RuntimeException(`Invalid user object provided for ${options.context}`)
  }

  const key = options.identifierKey ?? 'id'
  const id = options.getId ? options.getId(user) : (user[key] as UserId | undefined)

  if (id === undefined || id === null) {
    throw new RuntimeException(
      `Cannot use user object for ${options.context}. The value of "${key}" is undefined or null`
    )
  }

  if (typeof id !== 'string' && typeof id !== 'number' && typeof id !== 'bigint') {
    throw new RuntimeException(
      `Cannot use user object for ${options.context}. Expected "${key}" to be a string, number, or bigint`
    )
  }

  return id
}
