/*
 * @adonisjs/prisma
 *
 * (c) AdonisJS
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import { test } from '@japa/runner'
import { fileURLToPath } from 'node:url'
import { IgnitorFactory } from '@adonisjs/core/factories'

import PrismaSetup from '../../commands/prisma_setup.ts'

const BASE_URL = new URL('../../tmp/prisma-setup/', import.meta.url)

async function setupApp(
  fs: {
    baseUrl: URL
    create: (path: string, contents: string) => Promise<void>
    createJson: (path: string, contents: Record<string, any>) => Promise<void>
  },
  targetPkg = '@prisma/orm-postgres'
) {
  const ignitor = new IgnitorFactory()
    .withCoreProviders()
    .withCoreConfig()
    .create(fs.baseUrl, {
      importer: (filePath) => {
        if (filePath.startsWith('./') || filePath.startsWith('../')) {
          return import(new URL(filePath, fs.baseUrl).href)
        }
        return import(filePath)
      },
    })

  const app = ignitor.createApp('console')
  await app.init()
  await app.boot()

  await fs.createJson('package.json', { name: 'test-app', type: 'module' })
  await fs.createJson('tsconfig.json', {})
  await fs.create('adonisrc.ts', `export default defineConfig({})`)
  await fs.create('.env', `NODE_ENV=development\n`)
  await fs.create(
    'start/env.ts',
    `import { Env } from '@adonisjs/core/env'

export default await Env.create(new URL('../', import.meta.url), {})
`
  )
  await fs.create(
    'start/kernel.ts',
    `import router from '@adonisjs/core/services/router'
router.use([])
export const middleware = router.named({})
`
  )
  await fs.create(
    'prisma.config.ts',
    `import { defineConfig as ormConfig } from '${targetPkg}/config'
export default { orm: ormConfig({ contract: './prisma/contract.prisma' }) }
`
  )
  await fs.create(
    'prisma/contract.prisma',
    `// use prisma-8

capabilities {
  +postgres17
  +postgresDriver
}
`
  )

  return app
}

test.group('prisma:setup', (group) => {
  group.each.setup(({ context }) => {
    context.fs.baseUrl = BASE_URL
    context.fs.basePath = fileURLToPath(BASE_URL)
  })

  group.each.timeout(0)

  test('setup session auth integration for postgres', async ({ assert, fs }) => {
    const app = await setupApp(fs, '@prisma/orm-postgres')
    const ace = await app.container.make('ace')

    const command = await ace.create(PrismaSetup, ['auth', '--guard=session'])
    await command.exec()

    command.assertSucceeded()
    await assert.fileExists('config/auth.ts')
    await assert.fileExists('app/services/auth_service.ts')
    await assert.fileExists('app/middleware/auth_middleware.ts')
    await assert.fileExists('app/middleware/guest_middleware.ts')
    await assert.fileExists('app/middleware/silent_auth_middleware.ts')

    await assert.fileContains('config/auth.ts', [
      `import { sessionGuard } from '@adonisjs/auth/session'`,
      `import { sessionUserProvider } from '@adonisjs/prisma/auth'`,
      `service: () => import('#services/auth_service')`,
    ])
    const authConfigContents = await fs.contents('config/auth.ts')
    assert.notInclude(authConfigContents, 'tokensGuard')
    assert.notInclude(authConfigContents, 'basicAuthGuard')
    await assert.fileContains('app/services/auth_service.ts', [
      `PrismaRememberMeTokensProvider`,
      `client.orm.public.RememberMeToken`,
      `db.orm.public.User.where({ id }).first()`,
    ])
    await assert.fileContains('adonisrc.ts', '@adonisjs/auth/auth_provider')
    await assert.fileContains('start/kernel.ts', [
      '@adonisjs/auth/initialize_auth_middleware',
      '#middleware/auth_middleware',
      '#middleware/guest_middleware',
    ])
    await assert.fileContains('prisma/contract.prisma', ['model User {', 'model RememberMeToken {'])
  })

  test('setup access_tokens auth integration for sqlite without duplicating User model', async ({
    assert,
    fs,
  }) => {
    const app = await setupApp(fs, '@prisma/orm-sqlite')
    await fs.create(
      'prisma/contract.prisma',
      `// use prisma-8

capabilities {
  +sqlite3_39
  +sqliteDriver
}

model User {
  id Int @id @default(autoincrement())
}
`
    )

    const ace = await app.container.make('ace')
    const command = await ace.create(PrismaSetup, ['auth', '--guard=access_tokens'])
    await command.exec()

    command.assertSucceeded()
    await assert.fileContains('config/auth.ts', [
      `import { tokensGuard } from '@adonisjs/auth/access_tokens'`,
      `import { tokensUserProvider } from '@adonisjs/prisma/auth'`,
    ])
    await assert.fileContains('app/services/auth_service.ts', [
      `PrismaAccessTokensProvider`,
      `client.orm.AccessToken`,
      `db.orm.User.where({ id }).first()`,
    ])
    await assert.fileNotExists('app/middleware/guest_middleware.ts')

    const contract = await fs.contents('prisma/contract.prisma')
    assert.lengthOf(contract.match(/\bmodel\s+User\b/g) ?? [], 1)
    assert.include(contract, 'model AccessToken {')
  })

  test('setup basic_auth integration via interactive prompts', async ({ assert, fs }) => {
    const app = await setupApp(fs, '@prisma/orm-postgres')
    const ace = await app.container.make('ace')

    ace.prompt.trap('Select the integration you want to configure').chooseOption(0)
    ace.prompt.trap('Select the auth guard you want to use').chooseOption(2)

    const command = await ace.create(PrismaSetup, [])
    await command.exec()

    command.assertSucceeded()
    await assert.fileContains('config/auth.ts', [
      `import { basicAuthGuard } from '@adonisjs/auth/basic_auth'`,
      `import { basicAuthUserProvider } from '@adonisjs/prisma/auth'`,
    ])
    await assert.fileContains('app/services/auth_service.ts', [
      `verifyCredentials(email: string, password: string)`,
      `hash.verify(user.password, password)`,
    ])
  })

  test('fail on invalid integration or guard', async ({ fs }) => {
    const app = await setupApp(fs)
    const ace = await app.container.make('ace')
    ace.ui.switchMode('raw')

    const badIntegration = await ace.create(PrismaSetup, ['unknown'])
    await badIntegration.exec()
    badIntegration.assertFailed()
    badIntegration.assertLog(
      '[ red(error) ] Invalid integration "unknown". Supported integrations are: auth and limiter'
    )

    const badGuard = await ace.create(PrismaSetup, ['auth', '--guard=jwt'])
    await badGuard.exec()
    badGuard.assertFailed()
    badGuard.assertLog(
      '[ red(error) ] The selected guard "jwt" is invalid. Select one from: session, access_tokens, and basic_auth'
    )
  })

  test('detect custom contract path from prisma.config.ts and create file when missing', async ({
    assert,
    fs,
  }) => {
    const app = await setupApp(fs, '@prisma/orm-sqlite')
    await fs.remove('prisma/contract.prisma')
    await fs.create(
      'prisma.config.ts',
      `import { defineConfig as ormConfig } from '@prisma/orm-sqlite/config'
export default { orm: ormConfig({ contract: './database/schema/contract.prisma' }) }
`
    )

    const ace = await app.container.make('ace')
    const command = await ace.create(PrismaSetup, ['auth', '--guard=session'])
    await command.exec()

    command.assertSucceeded()
    await assert.fileExists('database/schema/contract.prisma')
    await assert.fileContains('database/schema/contract.prisma', [
      '// use prisma-8',
      '+sqlite3_39',
      '+sqliteDriver',
      'model User {',
      'model RememberMeToken {',
    ])
  })

  test('print models instead of writing PSL when contract is TypeScript', async ({
    assert,
    fs,
  }) => {
    const app = await setupApp(fs, '@prisma/orm-postgres')
    await fs.create(
      'prisma.config.ts',
      `import { defineConfig as ormConfig } from '@prisma/orm-postgres/config'
export default { orm: ormConfig({ contract: './prisma/contract.ts' }) }
`
    )
    await fs.create('prisma/contract.ts', 'export default {}')

    const ace = await app.container.make('ace')
    ace.ui.switchMode('raw')
    const command = await ace.create(PrismaSetup, ['auth', '--guard=access_tokens'])
    await command.exec()

    command.assertSucceeded()
    assert.equal(await fs.contents('prisma/contract.ts'), 'export default {}')
    command.assertLog(
      '[ blue(info) ] Detected TypeScript contract at "prisma/contract.ts". Add these models to your contract:'
    )
    assert.isTrue(
      command.logger.getLogs().some((entry) => entry.message.includes(`const AccessToken = model(`))
    )
  })

  test('setup limiter integration for postgres', async ({ assert, fs }) => {
    const app = await setupApp(fs, '@prisma/orm-postgres')
    const ace = await app.container.make('ace')

    const command = await ace.create(PrismaSetup, ['limiter'])
    await command.exec()

    command.assertSucceeded()
    await assert.fileExists('config/limiter.ts')
    await assert.fileExists('start/limiter.ts')
    await assert.fileContains('config/limiter.ts', [
      `import { defineConfig, stores } from '@adonisjs/limiter'`,
      `import { prismaStore } from '@adonisjs/prisma/limiter'`,
      `db: () => import('#prisma/db')`,
      `model: (db) => db.orm.public.RateLimit`,
    ])
    await assert.fileContains('start/limiter.ts', `limiter.define('global'`)
    await assert.fileContains('adonisrc.ts', '@adonisjs/limiter/limiter_provider')
    await assert.fileContains('.env', 'LIMITER_STORE=database')
    await assert.fileContains(
      'start/env.ts',
      `LIMITER_STORE: Env.schema.enum(['database', 'memory'] as const)`
    )
    await assert.fileContains('prisma/contract.prisma', [
      'model RateLimit {',
      'key    String  @id',
      'points Int     @default(0)',
      'expire BigInt?',
    ])
  })

  test('setup limiter integration for sqlite without duplicating RateLimit model', async ({
    assert,
    fs,
  }) => {
    const app = await setupApp(fs, '@prisma/orm-sqlite')
    await fs.create(
      'prisma/contract.prisma',
      `// use prisma-8

capabilities {
  +sqlite3_39
  +sqliteDriver
}

model RateLimit {
  key    String  @id
  points Int     @default(0)
  expire BigInt?
}
`
    )

    const ace = await app.container.make('ace')
    const command = await ace.create(PrismaSetup, ['limiter'])
    await command.exec()

    command.assertSucceeded()
    await assert.fileContains('config/limiter.ts', `model: (db) => db.orm.RateLimit`)

    const contract = await fs.contents('prisma/contract.prisma')
    assert.lengthOf(contract.match(/\bmodel\s+RateLimit\b/g) ?? [], 1)
  })
})
