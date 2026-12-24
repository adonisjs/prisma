/*
 * @adonisjs/prisma
 *
 * (c) AdonisJS
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import { join } from 'node:path'
import { mkdir, rm } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import timekeeper from 'timekeeper'
import { configDotenv } from 'dotenv'
import { getActiveTest } from '@japa/runner'
import { Emitter } from '@adonisjs/core/events'
import { AppFactory } from '@adonisjs/core/factories/app'
import { HttpContextFactory } from '@adonisjs/core/factories/http'
import { Hash } from '@adonisjs/core/hash'
import { Scrypt } from '@adonisjs/core/hash/drivers/scrypt'
import { Secret, base64 } from '@adonisjs/core/helpers'

import sqlite from '@prisma/orm-sqlite/runtime'
import { contractFromJson as sqliteContractFromJson } from '@prisma/orm-sqlite/static'
import type { Contract as SqliteContract } from './fixtures/sqlite/contract.d.ts'
import sqliteJson from './fixtures/sqlite/contract.json' with { type: 'json' }

import postgres from '@prisma/orm-postgres/runtime'
import { contractFromJson as pgContractFromJson } from '@prisma/orm-postgres/static'
import type { Contract as PgContract } from './fixtures/pg/contract.d.ts'
import pgJson from './fixtures/pg/contract.json' with { type: 'json' }

import mysql from '@prisma/orm-mysql/runtime'
import { contractFromJson as mysqlContractFromJson } from '@prisma/orm-mysql/static'
import type { Contract as MysqlContract } from './fixtures/mysql/contract.d.ts'
import mysqlJson from './fixtures/mysql/contract.json' with { type: 'json' }

import mariadb from '@prisma/orm-mariadb/runtime'
import { contractFromJson as mariadbContractFromJson } from '@prisma/orm-mariadb/static'
import type { Contract as MariadbContract } from './fixtures/mariadb/contract.d.ts'
import mariadbJson from './fixtures/mariadb/contract.json' with { type: 'json' }

import type { PrismaQueryClientLike, PrismaSqlClientLike } from '../src/types.ts'
import type { AccessTokenCollection, RememberMeTokenCollection } from '../modules/auth/types.ts'
import type { RateLimitCollection } from '../modules/limiter/types.ts'

configDotenv()

const silentLog = {
  info() {},
  warn() {},
  error() {},
}

/**
 * `@prisma/orm-target-mysql@8.0.1-ea.0` (shared by MySQL and MariaDB) omits the
 * built-in `uuidv7` runtime generator that Postgres and SQLite register. Supply
 * it via a runtime extension only when the adapter rejects the contract for
 * missing `uuidv7`, so this remains a no-op once Prisma fixes the adapter.
 */
function createMysqlClientWithUuidv7<Client>(
  create: (extensions?: any[]) => Client,
  targetId: 'mysql' | 'mariadb'
): Client {
  try {
    return create()
  } catch (error) {
    if (error instanceof Error && error.message.includes("mutation default generator 'uuidv7'")) {
      return create([
        {
          kind: 'extension',
          id: 'adonisjs-test-uuidv7',
          familyId: 'sql',
          targetId,
          codecs: () => [],
          mutationDefaultGenerators: () => [
            {
              id: 'uuidv7',
              stability: 'field',
              generate: () => randomUUID(),
            },
          ],
          create: () => ({ familyId: 'sql', targetId }),
        },
      ])
    }
    throw error
  }
}

export type TestUser = {
  id: number
  fullName: string | null
  email: string
  password: string
}

export type TestMember = {
  uid: string
  login: string
  digest: string
}

export type TestDatabase = {
  dialect: 'sqlite' | 'pg' | 'mysql' | 'mariadb'
  db: PrismaSqlClientLike<any>
  users: {
    create(data: Omit<TestUser, 'id'>): Promise<TestUser>
    where(filter: Partial<TestUser>): {
      first(): Promise<TestUser | null>
      deleteAndCount(): Promise<number>
    }
    select(...fields: (keyof TestUser)[]): any
  }
  members: {
    create(data: Omit<TestMember, 'uid'>): Promise<TestMember>
    where(filter: Partial<TestMember>): {
      first(): Promise<TestMember | null>
      deleteAndCount(): Promise<number>
    }
  }
  rememberMeTokens: (
    client: PrismaQueryClientLike<any>
  ) => RememberMeTokenCollection<number, number>
  accessTokens: (client: PrismaQueryClientLike<any>) => AccessTokenCollection<number, number>
  devices: (client: PrismaQueryClientLike<any>) => RememberMeTokenCollection<string, string>
  apiKeys: (client: PrismaQueryClientLike<any>) => AccessTokenCollection<string, string>
  rateLimits: RateLimitCollection
  customRateLimits: RateLimitCollection
}

export function getHasher() {
  return new Hash(new Scrypt({}))
}

export function createEmitter<Events extends Record<string, any> = Record<string, any>>() {
  const test = getActiveTest()
  if (!test) {
    throw new Error('Cannot use "createEmitter" outside of a Japa test')
  }

  const app = new AppFactory().create(test.context.fs.baseUrl, () => {})
  return new Emitter<Events>(app)
}

export function createHttpContext(authorization?: string) {
  const ctx = new HttpContextFactory().create()
  if (authorization) {
    ctx.request.request.headers.authorization = authorization
  }
  return ctx
}

export function timeTravel(secondsToTravel: number) {
  const test = getActiveTest()
  if (!test) {
    throw new Error('Cannot use "timeTravel" outside of a Japa test')
  }

  timekeeper.reset()
  const date = new Date()
  date.setSeconds(date.getSeconds() + secondsToTravel)
  timekeeper.travel(date)

  test.cleanup(() => {
    timekeeper.reset()
  })
}

export function freezeTime() {
  const test = getActiveTest()
  if (!test) {
    throw new Error('Cannot use "freezeTime" outside of a Japa test')
  }

  timekeeper.reset()
  timekeeper.freeze(new Date())

  test.cleanup(() => {
    timekeeper.reset()
  })
}

export function forgeToken(value: Secret<string>): Secret<string> {
  const [prefixAndId] = value.release().split('.')
  return new Secret(`${prefixAndId}.${base64.urlEncode('wrong-secret')}`)
}

export function uniqueEmail(prefix = 'user') {
  return `${prefix}-${randomUUID()}@example.com`
}

async function createSqliteTables(client: ReturnType<typeof sqlite<SqliteContract>>) {
  const statements = [
    `CREATE TABLE "User" (
      "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
      "fullName" TEXT,
      "email" TEXT NOT NULL UNIQUE,
      "password" TEXT NOT NULL
    )`,
    `CREATE TABLE "RememberMeToken" (
      "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
      "tokenableId" INTEGER NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
      "hash" TEXT NOT NULL,
      "createdAt" TEXT NOT NULL,
      "updatedAt" TEXT NOT NULL,
      "expiresAt" TEXT NOT NULL
    )`,
    `CREATE TABLE "AccessToken" (
      "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
      "tokenableId" INTEGER NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
      "type" TEXT NOT NULL,
      "name" TEXT,
      "hash" TEXT NOT NULL,
      "abilities" TEXT NOT NULL,
      "createdAt" TEXT NOT NULL,
      "updatedAt" TEXT NOT NULL,
      "lastUsedAt" TEXT,
      "expiresAt" TEXT
    )`,
    `CREATE TABLE "Member" (
      "uid" TEXT NOT NULL PRIMARY KEY,
      "login" TEXT NOT NULL UNIQUE,
      "digest" TEXT NOT NULL
    )`,
    `CREATE TABLE "Device" (
      "code" TEXT NOT NULL PRIMARY KEY,
      "owner" TEXT NOT NULL REFERENCES "Member"("uid") ON DELETE CASCADE,
      "fingerprint" TEXT NOT NULL,
      "issued" TEXT NOT NULL,
      "changed" TEXT NOT NULL,
      "deadline" TEXT NOT NULL
    )`,
    `CREATE TABLE "ApiKey" (
      "code" TEXT NOT NULL PRIMARY KEY,
      "owner" TEXT NOT NULL REFERENCES "Member"("uid") ON DELETE CASCADE,
      "category" TEXT NOT NULL,
      "label" TEXT,
      "fingerprint" TEXT NOT NULL,
      "permissions" TEXT NOT NULL,
      "issued" TEXT NOT NULL,
      "changed" TEXT NOT NULL,
      "seen" TEXT,
      "deadline" TEXT
    )`,
    `CREATE TABLE "RateLimit" (
      "key" TEXT NOT NULL PRIMARY KEY,
      "points" INTEGER NOT NULL DEFAULT 0,
      "expire" INTEGER
    )`,
    `CREATE TABLE "throttle_buckets" (
      "bucket_key" TEXT NOT NULL PRIMARY KEY,
      "hits" INTEGER NOT NULL DEFAULT 0,
      "expires_at" INTEGER
    )`,
  ]

  for (const sql of statements) {
    await client.execute(
      client.raw
        .sql([sql] as unknown as TemplateStringsArray)
        .affectedCount()
        .build()
    )
  }
}

async function createPgTables(client: ReturnType<typeof postgres<PgContract>>) {
  const statements = [
    `CREATE SCHEMA IF NOT EXISTS "identity"`,
    `DROP TABLE IF EXISTS "public"."AccessToken", "public"."RememberMeToken", "public"."User", "public"."RateLimit" CASCADE`,
    `DROP TABLE IF EXISTS "identity"."ApiKey", "identity"."Device", "identity"."Member", "identity"."throttle_buckets" CASCADE`,
    `CREATE TABLE "public"."User" (
      "id" SERIAL PRIMARY KEY,
      "fullName" TEXT,
      "email" TEXT NOT NULL UNIQUE,
      "password" TEXT NOT NULL
    )`,
    `CREATE TABLE "public"."RememberMeToken" (
      "id" SERIAL PRIMARY KEY,
      "tokenableId" INTEGER NOT NULL REFERENCES "public"."User"("id") ON DELETE CASCADE,
      "hash" TEXT NOT NULL,
      "createdAt" TIMESTAMPTZ(3) NOT NULL,
      "updatedAt" TIMESTAMPTZ(3) NOT NULL,
      "expiresAt" TIMESTAMPTZ(3) NOT NULL
    )`,
    `CREATE TABLE "public"."AccessToken" (
      "id" SERIAL PRIMARY KEY,
      "tokenableId" INTEGER NOT NULL REFERENCES "public"."User"("id") ON DELETE CASCADE,
      "type" TEXT NOT NULL,
      "name" TEXT,
      "hash" TEXT NOT NULL,
      "abilities" TEXT NOT NULL,
      "createdAt" TIMESTAMPTZ(3) NOT NULL,
      "updatedAt" TIMESTAMPTZ(3) NOT NULL,
      "lastUsedAt" TIMESTAMPTZ(3),
      "expiresAt" TIMESTAMPTZ(3)
    )`,
    `CREATE TABLE "identity"."Member" (
      "uid" TEXT PRIMARY KEY,
      "login" TEXT NOT NULL UNIQUE,
      "digest" TEXT NOT NULL
    )`,
    `CREATE TABLE "identity"."Device" (
      "code" TEXT PRIMARY KEY,
      "owner" TEXT NOT NULL REFERENCES "identity"."Member"("uid") ON DELETE CASCADE,
      "fingerprint" TEXT NOT NULL,
      "issued" TIMESTAMPTZ(3) NOT NULL,
      "changed" TIMESTAMPTZ(3) NOT NULL,
      "deadline" TIMESTAMPTZ(3) NOT NULL
    )`,
    `CREATE TABLE "identity"."ApiKey" (
      "code" TEXT PRIMARY KEY,
      "owner" TEXT NOT NULL REFERENCES "identity"."Member"("uid") ON DELETE CASCADE,
      "category" TEXT NOT NULL,
      "label" TEXT,
      "fingerprint" TEXT NOT NULL,
      "permissions" TEXT NOT NULL,
      "issued" TIMESTAMPTZ(3) NOT NULL,
      "changed" TIMESTAMPTZ(3) NOT NULL,
      "seen" TIMESTAMPTZ(3),
      "deadline" TIMESTAMPTZ(3)
    )`,
    `CREATE TABLE "public"."RateLimit" (
      "key" TEXT PRIMARY KEY,
      "points" INTEGER NOT NULL DEFAULT 0,
      "expire" BIGINT
    )`,
    `CREATE TABLE "identity"."throttle_buckets" (
      "bucket_key" TEXT PRIMARY KEY,
      "hits" INTEGER NOT NULL DEFAULT 0,
      "expires_at" BIGINT
    )`,
  ]

  for (const sql of statements) {
    await client.execute(
      client.raw
        .sql([sql] as unknown as TemplateStringsArray)
        .affectedCount()
        .build()
    )
  }
}

async function createMysqlLikeTables(
  client: ReturnType<typeof mysql<MysqlContract>> | ReturnType<typeof mariadb<MariadbContract>>
) {
  const statements = [
    `SET FOREIGN_KEY_CHECKS = 0`,
    `DROP TABLE IF EXISTS \`AccessToken\`, \`RememberMeToken\`, \`User\`, \`ApiKey\`, \`Device\`, \`Member\`, \`RateLimit\`, \`throttle_buckets\``,
    `SET FOREIGN_KEY_CHECKS = 1`,
    `CREATE TABLE \`User\` (
      \`id\` INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
      \`fullName\` VARCHAR(191) NULL,
      \`email\` VARCHAR(191) NOT NULL UNIQUE,
      \`password\` VARCHAR(191) NOT NULL
    )`,
    `CREATE TABLE \`RememberMeToken\` (
      \`id\` INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
      \`tokenableId\` INT NOT NULL,
      \`hash\` VARCHAR(191) NOT NULL,
      \`createdAt\` DATETIME(3) NOT NULL,
      \`updatedAt\` DATETIME(3) NOT NULL,
      \`expiresAt\` DATETIME(3) NOT NULL,
      CONSTRAINT \`RememberMeToken_tokenableId_fkey\` FOREIGN KEY (\`tokenableId\`) REFERENCES \`User\`(\`id\`) ON DELETE CASCADE
    )`,
    `CREATE TABLE \`AccessToken\` (
      \`id\` INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
      \`tokenableId\` INT NOT NULL,
      \`type\` VARCHAR(191) NOT NULL,
      \`name\` VARCHAR(191) NULL,
      \`hash\` VARCHAR(191) NOT NULL,
      \`abilities\` VARCHAR(191) NOT NULL,
      \`createdAt\` DATETIME(3) NOT NULL,
      \`updatedAt\` DATETIME(3) NOT NULL,
      \`lastUsedAt\` DATETIME(3) NULL,
      \`expiresAt\` DATETIME(3) NULL,
      CONSTRAINT \`AccessToken_tokenableId_fkey\` FOREIGN KEY (\`tokenableId\`) REFERENCES \`User\`(\`id\`) ON DELETE CASCADE
    )`,
    `CREATE TABLE \`Member\` (
      \`uid\` VARCHAR(191) NOT NULL PRIMARY KEY,
      \`login\` VARCHAR(191) NOT NULL UNIQUE,
      \`digest\` VARCHAR(191) NOT NULL
    )`,
    `CREATE TABLE \`Device\` (
      \`code\` VARCHAR(191) NOT NULL PRIMARY KEY,
      \`owner\` VARCHAR(191) NOT NULL,
      \`fingerprint\` VARCHAR(191) NOT NULL,
      \`issued\` DATETIME(3) NOT NULL,
      \`changed\` DATETIME(3) NOT NULL,
      \`deadline\` DATETIME(3) NOT NULL,
      CONSTRAINT \`Device_owner_fkey\` FOREIGN KEY (\`owner\`) REFERENCES \`Member\`(\`uid\`) ON DELETE CASCADE
    )`,
    `CREATE TABLE \`ApiKey\` (
      \`code\` VARCHAR(191) NOT NULL PRIMARY KEY,
      \`owner\` VARCHAR(191) NOT NULL,
      \`category\` VARCHAR(191) NOT NULL,
      \`label\` VARCHAR(191) NULL,
      \`fingerprint\` VARCHAR(191) NOT NULL,
      \`permissions\` VARCHAR(191) NOT NULL,
      \`issued\` DATETIME(3) NOT NULL,
      \`changed\` DATETIME(3) NOT NULL,
      \`seen\` DATETIME(3) NULL,
      \`deadline\` DATETIME(3) NULL,
      CONSTRAINT \`ApiKey_owner_fkey\` FOREIGN KEY (\`owner\`) REFERENCES \`Member\`(\`uid\`) ON DELETE CASCADE
    )`,
    `CREATE TABLE \`RateLimit\` (
      \`key\` VARCHAR(191) NOT NULL PRIMARY KEY,
      \`points\` INT NOT NULL DEFAULT 0,
      \`expire\` BIGINT NULL
    )`,
    `CREATE TABLE \`throttle_buckets\` (
      \`bucket_key\` VARCHAR(191) NOT NULL PRIMARY KEY,
      \`hits\` INT NOT NULL DEFAULT 0,
      \`expires_at\` BIGINT NULL
    )`,
  ]

  for (const sql of statements) {
    await client.execute(
      client.raw
        .sql([sql] as unknown as TemplateStringsArray)
        .affectedCount()
        .build()
    )
  }
}

/**
 * Creates an isolated Prisma 8 database client and schema for the active test
 * using the dialect specified by `process.env.DB` (`sqlite`, `pg`, `mysql`, `mariadb`).
 */
export async function createDatabase(): Promise<TestDatabase> {
  const test = getActiveTest()
  if (!test) {
    throw new Error('Cannot use "createDatabase" outside of a Japa test')
  }

  const dialect = (process.env.DB || 'sqlite') as TestDatabase['dialect']

  if (dialect === 'pg') {
    const { PG_USER, PG_PASSWORD, PG_HOST, PG_PORT, PG_DATABASE } = process.env
    const url = `postgresql://${PG_USER}:${PG_PASSWORD}@${PG_HOST}:${PG_PORT}/${PG_DATABASE}`
    const client = postgres({
      contract: pgContractFromJson<PgContract>(pgJson),
      url,
      log: silentLog,
    })

    await createPgTables(client)

    test.cleanup(async () => {
      await client.execute(
        client.raw
          .sql`DROP TABLE IF EXISTS "public"."AccessToken", "public"."RememberMeToken", "public"."User", "public"."RateLimit" CASCADE`
          .affectedCount()
          .build()
      )
      await client.execute(
        client.raw
          .sql`DROP TABLE IF EXISTS "identity"."ApiKey", "identity"."Device", "identity"."Member", "identity"."throttle_buckets" CASCADE`
          .affectedCount()
          .build()
      )
      await client.close()
    })

    return {
      dialect,
      db: client,
      users: client.orm.public.User as any,
      members: client.orm.identity.Member as any,
      rememberMeTokens: (c) => c.orm.public.RememberMeToken,
      accessTokens: (c) => c.orm.public.AccessToken,
      devices: (c) => c.orm.identity.Device,
      apiKeys: (c) => c.orm.identity.ApiKey,
      rateLimits: client.orm.public.RateLimit,
      customRateLimits: client.orm.identity.CustomRateLimit,
    }
  }

  if (dialect === 'mysql') {
    const { MYSQL_USER, MYSQL_PASSWORD, MYSQL_HOST, MYSQL_PORT, MYSQL_DATABASE } = process.env
    const url = `mysql://${MYSQL_USER}:${MYSQL_PASSWORD}@${MYSQL_HOST}:${MYSQL_PORT}/${MYSQL_DATABASE}?allowPublicKeyRetrieval=true`
    const client = createMysqlClientWithUuidv7(
      (extensions) =>
        mysql({
          contract: mysqlContractFromJson<MysqlContract>(mysqlJson),
          url,
          log: silentLog,
          extensions,
        }),
      'mysql'
    )

    await createMysqlLikeTables(client)

    test.cleanup(async () => {
      await client.execute(client.raw.sql`SET FOREIGN_KEY_CHECKS = 0`.affectedCount().build())
      await client.execute(
        client.raw
          .sql`DROP TABLE IF EXISTS \`AccessToken\`, \`RememberMeToken\`, \`User\`, \`ApiKey\`, \`Device\`, \`Member\`, \`RateLimit\`, \`throttle_buckets\``
          .affectedCount()
          .build()
      )
      await client.execute(client.raw.sql`SET FOREIGN_KEY_CHECKS = 1`.affectedCount().build())
      await client.close()
    })

    return {
      dialect,
      db: client,
      users: client.orm.User as any,
      members: client.orm.Member as any,
      rememberMeTokens: (c) => c.orm.RememberMeToken,
      accessTokens: (c) => c.orm.AccessToken,
      devices: (c) => c.orm.Device,
      apiKeys: (c) => c.orm.ApiKey,
      rateLimits: client.orm.RateLimit,
      customRateLimits: client.orm.CustomRateLimit,
    }
  }

  if (dialect === 'mariadb') {
    const { MARIADB_USER, MARIADB_PASSWORD, MARIADB_HOST, MARIADB_PORT, MARIADB_DATABASE } =
      process.env
    const url = `mysql://${MARIADB_USER}:${MARIADB_PASSWORD}@${MARIADB_HOST}:${MARIADB_PORT}/${MARIADB_DATABASE}`
    const client = createMysqlClientWithUuidv7(
      (extensions) =>
        mariadb({
          contract: mariadbContractFromJson<MariadbContract>(mariadbJson),
          url,
          log: silentLog,
          extensions,
        }),
      'mariadb'
    )

    await createMysqlLikeTables(client)

    test.cleanup(async () => {
      await client.execute(client.raw.sql`SET FOREIGN_KEY_CHECKS = 0`.affectedCount().build())
      await client.execute(
        client.raw
          .sql`DROP TABLE IF EXISTS \`AccessToken\`, \`RememberMeToken\`, \`User\`, \`ApiKey\`, \`Device\`, \`Member\`, \`RateLimit\`, \`throttle_buckets\``
          .affectedCount()
          .build()
      )
      await client.execute(client.raw.sql`SET FOREIGN_KEY_CHECKS = 1`.affectedCount().build())
      await client.close()
    })

    return {
      dialect,
      db: client,
      users: client.orm.User as any,
      members: client.orm.Member as any,
      rememberMeTokens: (c) => c.orm.RememberMeToken,
      accessTokens: (c) => c.orm.AccessToken,
      devices: (c) => c.orm.Device,
      apiKeys: (c) => c.orm.ApiKey,
      rateLimits: client.orm.RateLimit,
      customRateLimits: client.orm.CustomRateLimit,
    }
  }

  const basePath = test.context.fs.basePath
  await mkdir(basePath, { recursive: true })

  const client = sqlite({
    contract: sqliteContractFromJson<SqliteContract>(sqliteJson),
    path: join(basePath, 'db.sqlite3'),
    log: silentLog,
  })

  await createSqliteTables(client)

  test.cleanup(async () => {
    await client.close()
    await rm(basePath, { force: true, recursive: true, maxRetries: 3 })
  })

  return {
    dialect: 'sqlite',
    db: client,
    users: client.orm.User as any,
    members: client.orm.Member as any,
    rememberMeTokens: (c) => c.orm.RememberMeToken,
    accessTokens: (c) => c.orm.AccessToken,
    devices: (c) => c.orm.Device,
    apiKeys: (c) => c.orm.ApiKey,
    rateLimits: client.orm.RateLimit,
    customRateLimits: client.orm.CustomRateLimit,
  }
}
