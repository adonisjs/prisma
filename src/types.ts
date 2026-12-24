/*
 * @adonisjs/prisma
 *
 * (c) AdonisJS
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import type { BaseCommand } from '@adonisjs/core/ace'
import type { Codemods } from '@adonisjs/core/ace/codemods'
import type { ApplicationService } from '@adonisjs/core/types'

/**
 * Supported primary key types across Prisma SQL targets
 */
export type PrimaryKey = string | number | bigint

/**
 * Supported Prisma 8 SQL target identifiers
 */
export type PrismaSqlTarget = 'postgres' | 'sqlite' | 'mysql' | 'mariadb'

/**
 * Supported auth guard identifiers for `prisma:setup auth`
 */
export type AuthGuardName = 'session' | 'access_tokens' | 'basic_auth'

/**
 * Prisma target package and capability configuration used by setup scripts
 */
export type PrismaTargetConfig = {
  readonly id: PrismaSqlTarget
  readonly pkg: string
  readonly capabilities: readonly string[]
}

/**
 * PSL model definition synced into a project's Prisma contract file
 */
export type PrismaModelDefinition = {
  readonly name: string
  readonly definition: string
  readonly tsDefinition?: string
}

/**
 * Detected Prisma project settings parsed from `prisma.config.ts`
 */
export type PrismaProjectInfo = {
  readonly target: PrismaTargetConfig
  readonly ormPrefix: string
  readonly contractRelativePath: string
}

/**
 * Context passed to programmatic module setup scripts
 */
export type PrismaSetupContext = {
  readonly app: ApplicationService
  readonly codemods: Codemods
  readonly logger: BaseCommand['logger']
}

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

/**
 * Trusted static SQL fragment spliced directly into a compiled raw SQL template
 */
export type RawSqlFragment = {
  readonly [key: symbol]: true
  readonly text: string
}

/**
 * Compiled raw SQL template parts and bound parameter values for Prisma 8 `db.raw.sql`
 */
export type CompiledRawSql = {
  readonly strings: TemplateStringsArray
  readonly values: unknown[]
}

/**
 * Metadata extracted from a Prisma 8 ORM model collection and its contract
 */
export type InspectedModelMetadata = {
  readonly target: PrismaSqlTarget
  readonly tableName: string
  readonly modelName?: string
  readonly namespaceId?: string
  readonly tableRef: string
  readonly fieldColumns: Record<string, string>
  readonly columnCodecs: Record<string, string>
}
