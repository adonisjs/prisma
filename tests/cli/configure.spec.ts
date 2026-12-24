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
import Configure from '@adonisjs/core/commands/configure'

const BASE_URL = new URL('../../tmp/configure/', import.meta.url)

async function setupApp(fs: {
  baseUrl: URL
  create: (path: string, contents: string) => Promise<void>
  createJson: (path: string, contents: Record<string, any>) => Promise<void>
}) {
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

  await fs.create('.env', '')
  await fs.createJson('package.json', { name: 'test-app', type: 'module', imports: {} })
  await fs.createJson('tsconfig.json', {})
  await fs.create('start/env.ts', `export default Env.create(new URL('./'), {})`)
  await fs.create('adonisrc.ts', `export default defineConfig({})`)

  return app
}

test.group('Configure', (group) => {
  group.each.setup(({ context }) => {
    context.fs.baseUrl = BASE_URL
    context.fs.basePath = fileURLToPath(BASE_URL)
  })

  group.each.timeout(0)

  test('configure postgres target via CLI flags', async ({ assert, fs }) => {
    const app = await setupApp(fs)
    const ace = await app.container.make('ace')

    const command = await ace.create(Configure, ['../../index.js', '--db=postgres', '--no-install'])
    await command.exec()

    command.assertSucceeded()
    await assert.fileExists('prisma.config.ts')
    await assert.fileExists('prisma/contract.prisma')
    await assert.fileExists('prisma/db.ts')
    await assert.fileExists('providers/prisma_provider.ts')

    await assert.fileContains('prisma.config.ts', [
      `@prisma/orm-postgres/config`,
      `contract: './prisma/contract.prisma'`,
    ])
    await assert.fileContains('prisma/contract.prisma', ['+postgres17', '+postgresDriver'])
    await assert.fileContains('prisma/db.ts', [
      `@prisma/orm-postgres/runtime`,
      `url: env.get('DATABASE_URL')`,
    ])
    assert.notInclude(await fs.contents('prisma/db.ts'), 'app.terminating')
    await assert.fileContains('providers/prisma_provider.ts', [
      `export default class PrismaProvider`,
      `const { db } = await import('#prisma/db')`,
      `await db.close()`,
    ])
    await assert.fileContains('.env', 'DATABASE_URL=postgresql://root:root@127.0.0.1:5432/app')
    await assert.fileContains('start/env.ts', 'DATABASE_URL: Env.schema.string()')
    const pkg = JSON.parse(await fs.contents('package.json'))
    assert.equal(pkg.imports['#prisma/*'], './prisma/*.js')
    await assert.fileContains('adonisrc.ts', [
      '#providers/prisma_provider',
      '@adonisjs/prisma/commands',
      'prisma/contract.json',
    ])
  })

  test('configure sqlite target via interactive prompt', async ({ assert, fs }) => {
    const app = await setupApp(fs)
    const ace = await app.container.make('ace')

    ace.prompt.trap('Select the database you want to use with Prisma').chooseOption(1)
    ace.prompt
      .trap('Do you want to install additional packages required by "@adonisjs/prisma"?')
      .reject()

    const command = await ace.create(Configure, ['../../index.js'])
    await command.exec()

    command.assertSucceeded()
    await assert.fileContains('prisma.config.ts', '@prisma/orm-sqlite/config')
    await assert.fileContains('prisma/contract.prisma', ['+sqlite3_39', '+sqliteDriver'])
    await assert.fileContains('prisma/db.ts', [
      `@prisma/orm-sqlite/runtime`,
      `path: env.get('DATABASE_URL')`,
    ])
    await assert.fileContains('.env', 'DATABASE_URL=./tmp/app.sqlite3')
  })

  test('fail when an invalid database target is passed', async ({ fs }) => {
    const app = await setupApp(fs)
    const ace = await app.container.make('ace')
    ace.ui.switchMode('raw')

    const command = await ace.create(Configure, ['../../index.js', '--db=oracle', '--no-install'])
    await command.exec()

    command.assertFailed()
    command.assertLog(
      '[ red(error) ] The selected database "oracle" is invalid. Select one from: postgres, sqlite, mysql, and mariadb'
    )
  })
})
