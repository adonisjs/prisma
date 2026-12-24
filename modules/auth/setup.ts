/*
 * @adonisjs/prisma
 *
 * (c) AdonisJS
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import { PrismaProject } from '../../src/prisma_project.ts'
import type { AuthGuardName, PrismaModelDefinition, PrismaSetupContext } from '../../src/types.ts'
import { stubsRoot } from '../../stubs/main.ts'

export const AUTH_GUARDS: readonly AuthGuardName[] = ['session', 'access_tokens', 'basic_auth']

const USER_MODEL: PrismaModelDefinition = {
  name: 'User',
  definition: `model User {
  id       Int     @id @default(autoincrement())
  fullName String?
  email    String  @unique
  password String
}`,
  tsDefinition: `const User = model('User', {
  fields: {
    id: field.column(type.Int()).id().default(autoincrement()),
    fullName: field.column(type.String()).optional(),
    email: field.column(type.String()).unique(),
    password: field.column(type.String()),
  },
})`,
}

const REMEMBER_ME_TOKEN_MODEL: PrismaModelDefinition = {
  name: 'RememberMeToken',
  definition: `model RememberMeToken {
  id          Int      @id @default(autoincrement())
  tokenableId Int
  user        User     @relation(fields: [tokenableId], references: [id], onDelete: Cascade)
  hash        String
  createdAt   DateTime
  updatedAt   DateTime
  expiresAt   DateTime

  @@index([tokenableId])
}`,
  tsDefinition: `const RememberMeToken = model('RememberMeToken', {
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
})`,
}

const ACCESS_TOKEN_MODEL: PrismaModelDefinition = {
  name: 'AccessToken',
  definition: `model AccessToken {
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
}`,
  tsDefinition: `const AccessToken = model('AccessToken', {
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
}))`,
}

/**
 * Programmatically configures `@adonisjs/auth` for a Prisma project.
 * Does not import `@adonisjs/auth`, so it can run before peer dependencies are installed.
 */
export async function setupAuth(
  context: PrismaSetupContext & { guard: AuthGuardName }
): Promise<void> {
  const { app, codemods, logger, guard } = context
  const project = new PrismaProject(app, logger)
  const info = await project.detect()

  await codemods.makeUsingStub(stubsRoot, 'auth/config.stub', { guard })
  await codemods.makeUsingStub(stubsRoot, 'auth/service.stub', {
    guard,
    ormPrefix: info.ormPrefix,
    clientOrmPrefix: info.ormPrefix.replace(/^db\./, 'client.'),
  })

  await codemods.makeUsingStub(stubsRoot, 'auth/middleware/auth.stub', {
    entity: app.generators.createEntity('auth'),
  })

  if (guard === 'session') {
    await codemods.makeUsingStub(stubsRoot, 'auth/middleware/guest.stub', {
      entity: app.generators.createEntity('guest'),
    })
    await codemods.makeUsingStub(stubsRoot, 'auth/middleware/silent_auth.stub', {
      entity: app.generators.createEntity('silent_auth'),
    })
  }

  await codemods.updateRcFile((rcFile) => {
    rcFile.addProvider('@adonisjs/auth/auth_provider')
  })

  await codemods.registerMiddleware('router', [
    { path: '@adonisjs/auth/initialize_auth_middleware' },
  ])

  await codemods.registerMiddleware('named', [
    { name: 'auth', path: '#middleware/auth_middleware' },
    ...(guard === 'session' ? [{ name: 'guest', path: '#middleware/guest_middleware' }] : []),
  ])

  const models: PrismaModelDefinition[] = [USER_MODEL]
  if (guard === 'session') {
    models.push(REMEMBER_ME_TOKEN_MODEL)
  } else if (guard === 'access_tokens') {
    models.push(ACCESS_TOKEN_MODEL)
  }

  await project.syncModels(models, info)
}
