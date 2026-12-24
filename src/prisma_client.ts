/*
 * @adonisjs/prisma
 *
 * (c) AdonisJS
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import { RuntimeException } from '@adonisjs/core/exceptions'
import { isObject } from './helpers.ts'
import type {
  PrismaContractLike,
  PrismaSqlClientLike,
  PrismaSqlQueryClientLike,
  PrismaSqlTarget,
} from './types.ts'

export const SUPPORTED_SQL_TARGETS: readonly PrismaSqlTarget[] = [
  'postgres',
  'sqlite',
  'mysql',
  'mariadb',
]

const RAW_FRAGMENT = Symbol('prisma.raw.fragment')

export type RawSqlFragment = {
  readonly [RAW_FRAGMENT]: true
  readonly text: string
}

export type CompiledRawSql = {
  readonly strings: TemplateStringsArray
  readonly values: unknown[]
}

/**
 * Marks a trusted SQL fragment (such as a quoted contract identifier or keyword)
 * to be spliced directly into a `sql` template instead of bound as a parameter.
 */
export function raw(text: string): RawSqlFragment {
  return { [RAW_FRAGMENT]: true, text }
}

function isRawFragment(value: unknown): value is RawSqlFragment {
  return typeof value === 'object' && value !== null && RAW_FRAGMENT in value
}

/**
 * Tagged template helper that combines static SQL fragments (`raw(...)`) with
 * parameterized values into arguments accepted by Prisma 8's `db.raw.sql(...)`.
 */
export function sql(strings: TemplateStringsArray, ...interpolations: unknown[]): CompiledRawSql {
  const parts: string[] = [strings[0]]
  const values: unknown[] = []

  for (const [i, value] of interpolations.entries()) {
    const nextString = strings[i + 1]

    if (isRawFragment(value)) {
      parts[parts.length - 1] += value.text + nextString
    } else {
      values.push(value)
      parts.push(nextString)
    }
  }

  return {
    strings: Object.assign([...parts], { raw: [...parts] }) as unknown as TemplateStringsArray,
    values,
  }
}

/**
 * Quotes a SQL identifier safely for the given Prisma SQL target
 */
export function quoteIdentifier(identifier: string, target: PrismaSqlTarget): string {
  if (target === 'mysql' || target === 'mariadb') {
    return `\`${identifier.replaceAll('`', '``')}\``
  }
  return `"${identifier.replaceAll('"', '""')}"`
}

export type InspectedModelMetadata = {
  readonly target: PrismaSqlTarget
  readonly tableName: string
  readonly modelName?: string
  readonly namespaceId?: string
  readonly tableRef: string
  readonly fieldColumns: Record<string, string>
  readonly columnCodecs: Record<string, string>
}

/**
 * Inspects a Prisma 8 ORM model collection and its contract to extract the
 * SQL dialect, table reference, field-to-column `@map` names, and column codecs.
 */
export function inspectPrismaModel(
  model: unknown,
  db: PrismaSqlClientLike<any>
): InspectedModelMetadata {
  if (!isObject(model)) {
    throw new RuntimeException(
      'Invalid Prisma model collection. Pass a Prisma 8 ORM model collection (e.g. db.orm.public.RateLimit).'
    )
  }

  const contract = (model.contract ?? db.contract) as PrismaContractLike | undefined
  const target = contract?.target as PrismaSqlTarget | undefined

  if (!target || !SUPPORTED_SQL_TARGETS.includes(target)) {
    throw new RuntimeException(
      `Unsupported Prisma target "${target ?? 'unknown'}". Only PostgreSQL, MySQL, MariaDB, and SQLite are supported.`
    )
  }

  const tableName = model.tableName as string | undefined
  const modelName = model.modelName as string | undefined
  const namespaceId = model.namespaceId as string | undefined

  if (!tableName) {
    throw new RuntimeException('Unable to resolve table name from the Prisma model collection.')
  }

  const domainNamespaces = contract?.domain?.namespaces
  const domainModel =
    (namespaceId !== undefined && modelName !== undefined
      ? domainNamespaces?.[namespaceId]?.models?.[modelName]
      : undefined) ??
    (modelName !== undefined
      ? Object.values(domainNamespaces ?? {})
          .map((ns) => ns?.models?.[modelName])
          .find(Boolean)
      : undefined)

  const fieldColumns: Record<string, string> = {}
  for (const [field, mapping] of Object.entries(domainModel?.storage?.fields ?? {})) {
    if (mapping?.column) {
      fieldColumns[field] = mapping.column
    }
  }

  const storageNamespaces = contract?.storage?.namespaces
  const storageTable =
    (namespaceId !== undefined
      ? storageNamespaces?.[namespaceId]?.entries?.table?.[tableName]
      : undefined) ??
    Object.values(storageNamespaces ?? {})
      .map((ns) => ns?.entries?.table?.[tableName])
      .find(Boolean)

  const columnCodecs: Record<string, string> = {}
  for (const [column, meta] of Object.entries(storageTable?.columns ?? {})) {
    if (meta?.codecId) {
      columnCodecs[column] = meta.codecId
    }
  }

  const quotedTable = quoteIdentifier(tableName, target)
  const tableRef =
    target === 'postgres' && namespaceId && namespaceId !== 'unbound'
      ? `${quoteIdentifier(namespaceId, target)}.${quotedTable}`
      : quotedTable

  return {
    target,
    tableName,
    modelName,
    namespaceId,
    tableRef,
    fieldColumns,
    columnCodecs,
  }
}

/**
 * Internal base class wrapping a Prisma 8 SQL client and inspected model metadata
 * for integrations that execute dialect-aware SQL queries.
 */
export abstract class BasePrismaClient {
  protected readonly db: PrismaSqlClientLike<any>
  protected readonly metadata: InspectedModelMetadata

  get target(): PrismaSqlTarget {
    return this.metadata.target
  }

  get tableRef(): string {
    return this.metadata.tableRef
  }

  constructor(db: PrismaSqlClientLike<any>, metadata: InspectedModelMetadata) {
    this.db = db
    this.metadata = metadata
  }

  /**
   * Quotes a SQL identifier for the active dialect
   */
  protected quote(identifier: string): string {
    return quoteIdentifier(identifier, this.metadata.target)
  }

  /**
   * Returns the unquoted database column name for a logical Prisma field (respecting `@map`)
   */
  protected columnName(field: string): string {
    return this.metadata.fieldColumns[field] ?? field
  }

  /**
   * Returns the quoted database column name for a logical Prisma field
   */
  protected quotedColumn(field: string): string {
    return this.quote(this.columnName(field))
  }

  /**
   * Returns the Prisma codec ID for a database column
   */
  protected columnCodec(column: string): string | undefined {
    return this.metadata.columnCodecs[column]
  }

  /**
   * Executes a row-returning raw SQL query and returns the first decoded row or `null`
   */
  protected queryFirst<Row>(
    query: CompiledRawSql,
    rowSpec: Record<string, string | { readonly codecId: string; readonly nullable?: boolean }>,
    client: PrismaSqlQueryClientLike<any> = this.db
  ): Promise<Row | null> {
    const plan = client.raw
      .sql(query.strings, ...query.values)
      .returnsRow(rowSpec)
      .build()

    return client.query<Row>(plan).first()
  }

  /**
   * Executes a non-returning raw SQL statement and returns its affected row count
   */
  protected execute(
    query: CompiledRawSql,
    client: PrismaSqlQueryClientLike<any> = this.db
  ): Promise<{ readonly affectedRows: number }> {
    const plan = client.raw
      .sql(query.strings, ...query.values)
      .affectedCount()
      .build()

    return client.execute(plan)
  }
}
