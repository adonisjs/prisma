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
 * Supported Prisma 8 SQL target identifiers
 */
export type PrismaSqlTarget = 'postgres' | 'sqlite' | 'mysql' | 'mariadb'

/**
 * Minimal structural representation of a Prisma 8 contract used to
 * inspect table names, column mappings, and codecs without depending
 * on a target package.
 */
export type PrismaContractLike = {
  readonly target?: string
  readonly domain?: {
    readonly namespaces?: Record<
      string,
      {
        readonly models?: Record<
          string,
          {
            readonly storage?: {
              readonly namespaceId?: string
              readonly table?: string
              readonly fields?: Record<string, { readonly column?: string }>
            }
          }
        >
      }
    >
  }
  readonly storage?: {
    readonly namespaces?: Record<
      string,
      {
        readonly entries?: {
          readonly table?: Record<
            string,
            {
              readonly primaryKey?: { readonly columns?: readonly string[] }
              readonly columns?: Record<
                string,
                { readonly codecId?: string; readonly nullable?: boolean }
              >
            }
          >
        }
      }
    >
  }
}

/**
 * Minimal raw SQL builder surface exposed by a Prisma 8 SQL client
 */
export type PrismaRawSqlBuilder = {
  returnsRow(
    spec: Record<string, string | { readonly codecId: string; readonly nullable?: boolean }>
  ): { build(): any }
  affectedCount(): { build(): any }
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
 * Prisma 8 SQL queryable surface supporting raw parameterized SQL queries
 */
export type PrismaSqlQueryClientLike<Orm = any> = PrismaQueryClientLike<Orm> & {
  readonly raw: {
    sql(strings: TemplateStringsArray, ...values: unknown[]): PrismaRawSqlBuilder
  }
  query<Row = Record<string, unknown>>(
    plan: any
  ): AsyncIterable<Row> & { first(): Promise<Row | null> }
  execute(plan: any): Promise<{ readonly affectedRows: number }>
}

/**
 * Prisma 8 SQL client surface with raw SQL execution and interactive transactions
 */
export type PrismaSqlClientLike<Orm = any> = PrismaSqlQueryClientLike<Orm> & {
  readonly contract?: PrismaContractLike
  transaction<T>(run: (tx: PrismaSqlQueryClientLike<Orm>) => PromiseLike<T>): Promise<T>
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
