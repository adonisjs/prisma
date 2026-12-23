/*
 * @adonisjs/prisma
 *
 * (c) AdonisJS
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

/**
 * Supported primary key types across Prisma SQL targets
 */
export type PrimaryKey = string | number | bigint

/**
 * Minimal structural representation of a Prisma 8 contract used to
 * inspect table primary key codecs without depending on a target package.
 */
export type PrismaContractLike = {
  readonly storage?: {
    readonly namespaces?: Record<
      string,
      {
        readonly entries?: {
          readonly table?: Record<
            string,
            {
              readonly primaryKey?: { readonly columns?: readonly string[] }
              readonly columns?: Record<string, { readonly codecId?: string }>
            }
          >
        }
      }
    >
  }
}

/**
 * Minimal query client surface shared by a Prisma 8 SQL client and
 * its interactive transaction context (`tx`).
 */
export type PrismaQueryClientLike<Orm = any> = {
  readonly orm: Orm
}

/**
 * Minimal Prisma 8 SQL client surface shared across Postgres, SQLite,
 * MySQL, and MariaDB targets.
 */
export type PrismaClientLike<Orm = any> = PrismaQueryClientLike<Orm> & {
  readonly contract?: PrismaContractLike
  transaction<T>(run: (tx: PrismaQueryClientLike<Orm>) => PromiseLike<T>): Promise<T>
}

/**
 * Module shapes accepted by lazy database loaders (e.g. `() => import('#prisma/db')`)
 */
export type PrismaDbModule<Client extends PrismaClientLike<any>> =
  { db: Client } | { default: Client } | Client

/**
 * Accepts either a Prisma client instance directly or a lazy loader function
 */
export type PrismaDbLoader<Client extends PrismaClientLike<any>> =
  Client | (() => Promise<PrismaDbModule<Client>>)
