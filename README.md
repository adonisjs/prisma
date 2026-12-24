# @adonisjs/prisma

<br />

[![gh-workflow-image]][gh-workflow-url] [![npm-image]][npm-url] ![][typescript-image] [![license-image]][license-url]

## Introduction

Official Prisma 8 integration for AdonisJS. Use Prisma ORM directly for queries and migrations, and use `@adonisjs/prisma` to connect Prisma with AdonisJS packages such as `@adonisjs/auth` and `@adonisjs/limiter`.

Supports Prisma 8 SQL targets: PostgreSQL (`@prisma/orm-postgres`), SQLite (`@prisma/orm-sqlite`), MySQL (`@prisma/orm-mysql`), and MariaDB (`@prisma/orm-mariadb`).

## Setup

Install and configure `@adonisjs/prisma`:

```sh
node ace add @adonisjs/prisma
```

Or pass flags directly:

```sh
node ace configure @adonisjs/prisma --db=postgres
```

This scaffolds `prisma.config.ts`, `prisma/contract.prisma`, `prisma/db.ts`, and `providers/prisma_provider.ts` (which closes `db` on app shutdown), sets `DATABASE_URL` in `.env` and `start/env.ts`, adds the `#prisma/*` import alias, registers `#providers/prisma_provider` and `@adonisjs/prisma/commands`, and copies `prisma/contract.json` into production builds.

## Auth integration

Run the setup command to wire `@adonisjs/auth` with Prisma:

```sh
node ace prisma:setup auth --guard=session
```

Supported guards: `session`, `access_tokens`, `basic_auth`.

### Schema (`contract.prisma` or `contract.ts`)

**PSL (`prisma/contract.prisma`)**:

```prisma
model User {
  id       Int     @id @default(autoincrement())
  fullName String?
  email    String  @unique
  password String
}

model RememberMeToken {
  id          Int      @id @default(autoincrement())
  tokenableId Int
  user        User     @relation(fields: [tokenableId], references: [id], onDelete: Cascade)
  hash        String
  createdAt   DateTime
  updatedAt   DateTime
  expiresAt   DateTime

  @@index([tokenableId])
}

model AccessToken {
  id          Int       @id @default(autoincrement())
  tokenableId Int
  user        User      @relation(fields: [tokenableId], references: [id], onDelete: Cascade)
  type        String
  name        String?
  hash        String
  abilities   String
  createdAt   DateTime
  updatedAt   DateTime
  lastUsedAt  DateTime?
  expiresAt   DateTime?

  @@index([tokenableId, type])
}
```

**TypeScript (`prisma/contract.ts`)**:

```ts
import {
  autoincrement,
  defineContract,
  postgres17,
  postgresDriver,
} from '@prisma/orm-postgres/contract-builder'

export const contract = defineContract(
  { requiredCapabilities: [...postgres17, ...postgresDriver] },
  ({ field, model, rel, type }) => {
    const User = model('User', {
      fields: {
        id: field.column(type.Int()).id().default(autoincrement()),
        fullName: field.column(type.String()).optional(),
        email: field.column(type.String()).unique(),
        password: field.column(type.String()),
      },
    })

    const RememberMeToken = model('RememberMeToken', {
      fields: {
        id: field.column(type.Int()).id().default(autoincrement()),
        tokenableId: field.column(type.Int()),
        hash: field.column(type.String()),
        createdAt: field.column(type.DateTime()),
        updatedAt: field.column(type.DateTime()),
        expiresAt: field.column(type.DateTime()),
      },
      relations: {
        user: rel.belongsTo(User, { from: 'tokenableId', to: 'id' }).sql({
          fk: { onDelete: 'cascade' },
        }),
      },
    })

    const AccessToken = model('AccessToken', {
      fields: {
        id: field.column(type.Int()).id().default(autoincrement()),
        tokenableId: field.column(type.Int()),
        type: field.column(type.String()),
        name: field.column(type.String()).optional(),
        hash: field.column(type.String()),
        abilities: field.column(type.String()),
        createdAt: field.column(type.DateTime()),
        updatedAt: field.column(type.DateTime()),
        lastUsedAt: field.column(type.DateTime()).optional(),
        expiresAt: field.column(type.DateTime()).optional(),
      },
      relations: {
        user: rel.belongsTo(User, { from: 'tokenableId', to: 'id' }).sql({
          fk: { onDelete: 'cascade' },
        }),
      },
    }).sql(({ cols, constraints }) => ({
      indexes: [constraints.index([cols.tokenableId, cols.type])],
    }))

    return {
      models: { User, RememberMeToken, AccessToken },
    }
  }
)
```

### Runtime service (`app/services/auth_service.ts`)

All Prisma queries, password checks, and token providers live in your application service:

```ts
import { db } from '#prisma/db'
import hash from '@adonisjs/core/services/hash'
import { PrismaAccessTokensProvider, PrismaRememberMeTokensProvider } from '@adonisjs/prisma/auth'

export default class AuthService {
  rememberMeTokens = new PrismaRememberMeTokensProvider({
    db,
    tokens: (client) => client.orm.public.RememberMeToken,
  })

  accessTokens = new PrismaAccessTokensProvider({
    db,
    tokens: (client) => client.orm.public.AccessToken,
    prefix: 'oat_',
    expiresIn: '30 days',
  })

  findById(id: number) {
    return db.orm.public.User.select('id', 'email', 'fullName').where({ id }).first()
  }

  async verifyCredentials(email: string, password: string) {
    const user = await db.orm.public.User.where({ email }).first()
    if (!user) {
      await hash.make(password)
      return null
    }
    if (!(await hash.verify(user.password, password))) {
      return null
    }
    return user
  }
}
```

### Auth config (`config/auth.ts`)

`config/auth.ts` stays pure configuration and lazily loads the service through the AdonisJS IoC container:

```ts
import { defineConfig } from '@adonisjs/auth'
import { sessionGuard } from '@adonisjs/auth/session'
import { tokensGuard } from '@adonisjs/auth/access_tokens'
import { basicAuthGuard } from '@adonisjs/auth/basic_auth'
import {
  basicAuthUserProvider,
  sessionUserProvider,
  tokensUserProvider,
} from '@adonisjs/prisma/auth'

export default defineConfig({
  default: 'web',
  guards: {
    web: sessionGuard({
      useRememberMeTokens: true,
      provider: sessionUserProvider({
        service: () => import('#services/auth_service'),
      }),
    }),
    api: tokensGuard({
      provider: tokensUserProvider({
        service: () => import('#services/auth_service'),
      }),
    }),
    basic: basicAuthGuard({
      provider: basicAuthUserProvider({
        service: () => import('#services/auth_service'),
      }),
    }),
  },
})
```

### Multiple guards and custom keys

- For separate user tables (e.g. `User` and `Merchant`), create a second service (`#services/merchant_auth_service`).
- For multiple token tables on the same service, pass `tokens: (service) => service.personalTokens` to `tokensUserProvider` or `sessionUserProvider`.
- For non-`id` primary keys (e.g. `uid`), set `identifierKey = 'uid' as const` (or define `getId(user)`) on the service and pass `identifierKey: 'uid'` to the token provider. Token IDs decoded from cookies and headers are parsed automatically using the primary key codec in `db.contract`.

## Limiter integration

Run the setup command to wire `@adonisjs/limiter` with Prisma:

```sh
node ace prisma:setup limiter
```

This scaffolds `config/limiter.ts` and `start/limiter.ts`, registers `@adonisjs/limiter/limiter_provider`, sets `LIMITER_STORE=database` in `.env` and `start/env.ts`, and adds `model RateLimit` to your Prisma contract.

### Schema (`contract.prisma` or `contract.ts`)

**PSL (`prisma/contract.prisma`)**:

```prisma
model RateLimit {
  key    String  @id
  points Int     @default(0)
  expire BigInt?
}
```

**TypeScript (`prisma/contract.ts`)**:

```ts
const RateLimit = model('RateLimit', {
  fields: {
    key: field.column(type.String()).id(),
    points: field.column(type.Int()).default(0),
    expire: field.column(type.BigInt()).optional(),
  },
})
```

### Limiter config (`config/limiter.ts`)

```ts
import env from '#start/env'
import { defineConfig, stores } from '@adonisjs/limiter'
import { prismaStore } from '@adonisjs/prisma/limiter'

const limiterConfig = defineConfig({
  default: env.get('LIMITER_STORE'),
  stores: {
    database: prismaStore({
      db: () => import('#prisma/db'),
      model: (db) => db.orm.public.RateLimit,
    }),
    memory: stores.memory({}),
  },
})
```

`PrismaLimiterStore` uses atomic SQL upserts across PostgreSQL, SQLite, MySQL, and MariaDB, and respects `@map`, `@@map`, and PostgreSQL namespaces from your Prisma contract.

## Tests

SQLite tests run with zero external services:

```sh
npm run test:sqlite
```

To run against PostgreSQL, MySQL, and MariaDB:

```sh
docker compose up -d --wait
npm test
```

## License

AdonisJS Prisma is open-sourced software licensed under the [MIT license](LICENSE.md).

[gh-workflow-image]: https://img.shields.io/github/actions/workflow/status/adonisjs/prisma/checks.yml?style=for-the-badge
[gh-workflow-url]: https://github.com/adonisjs/prisma/actions/workflows/checks.yml 'Github action'
[npm-image]: https://img.shields.io/npm/v/@adonisjs/prisma/latest.svg?style=for-the-badge&logo=npm
[npm-url]: https://www.npmjs.com/package/@adonisjs/prisma/v/latest 'npm'
[typescript-image]: https://img.shields.io/badge/Typescript-294E80.svg?style=for-the-badge&logo=typescript
[license-url]: LICENSE.md
[license-image]: https://img.shields.io/github/license/adonisjs/prisma?style=for-the-badge
