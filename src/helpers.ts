/*
 * @adonisjs/prisma
 *
 * (c) AdonisJS
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import { RuntimeException } from '@adonisjs/core/exceptions'
import type { PrismaClientLike, PrismaDbLoader } from './types.ts'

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
