/*
 * @adonisjs/prisma
 *
 * (c) AdonisJS
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import string from '@adonisjs/core/helpers/string'
import type Configure from '@adonisjs/core/commands/configure'
import { stubsRoot } from './stubs/main.ts'

/**
 * Supported Prisma 8 SQL targets
 */
export const TARGETS = {
  postgres: {
    id: 'postgres',
    name: 'PostgreSQL',
    pkg: '@prisma/orm-postgres',
    factoryName: 'postgres',
    bindingKey: 'url',
    capabilities: ['+postgres17', '+postgresDriver'],
    envUrl: 'postgresql://root:root@127.0.0.1:5432/app',
    extraPackages: [
      { name: 'pg', isDevDependency: false },
      { name: '@types/pg', isDevDependency: true },
    ],
  },
  sqlite: {
    id: 'sqlite',
    name: 'SQLite',
    pkg: '@prisma/orm-sqlite',
    factoryName: 'sqlite',
    bindingKey: 'path',
    capabilities: ['+sqlite3_39', '+sqliteDriver'],
    envUrl: './tmp/app.sqlite3',
    extraPackages: [],
  },
  mysql: {
    id: 'mysql',
    name: 'MySQL',
    pkg: '@prisma/orm-mysql',
    factoryName: 'mysql',
    bindingKey: 'url',
    capabilities: ['+mysql8_4', '+mysqlDriver'],
    envUrl: 'mysql://root:root@127.0.0.1:3306/app',
    extraPackages: [],
  },
  mariadb: {
    id: 'mariadb',
    name: 'MariaDB',
    pkg: '@prisma/orm-mariadb',
    factoryName: 'mariadb',
    bindingKey: 'url',
    capabilities: ['+mariadb10_11', '+mariadbDriver'],
    envUrl: 'mysql://root:root@127.0.0.1:3306/app',
    extraPackages: [],
  },
} as const

type TargetName = keyof typeof TARGETS

/**
 * Configures the `@adonisjs/prisma` package
 */
export async function configure(command: Configure) {
  let selectedTarget: string | undefined = command.parsedFlags.db
  let shouldInstallPackages: boolean | undefined = command.parsedFlags.install

  /**
   * Prompt to select a SQL target when the `--db` flag is not provided
   */
  if (selectedTarget === undefined) {
    selectedTarget = await command.prompt.choice(
      'Select the database you want to use with Prisma',
      Object.values(TARGETS).map((target) => ({
        name: target.id,
        message: target.name,
      })),
      {
        validate(value) {
          return !value ? 'Please select a database target' : true
        },
      }
    )
  }

  /**
   * Ensure the selected target is supported
   */
  if (!(selectedTarget! in TARGETS)) {
    command.exitCode = 1
    command.logger.error(
      `The selected database "${selectedTarget}" is invalid. Select one from: ${string.sentence(
        Object.keys(TARGETS)
      )}`
    )
    return
  }

  const target = TARGETS[selectedTarget as TargetName]

  /**
   * Prompt to install required packages when `--install` / `--no-install` is not set
   */
  if (shouldInstallPackages === undefined) {
    shouldInstallPackages = await command.prompt.confirm(
      'Do you want to install additional packages required by "@adonisjs/prisma"?'
    )
  }

  const codemods = await command.createCodemods()

  /**
   * Publish Prisma config, contract, runtime client, and lifecycle provider files
   */
  await codemods.makeUsingStub(stubsRoot, 'prisma/config.stub', { target })
  await codemods.makeUsingStub(stubsRoot, 'prisma/contract.stub', { target })
  await codemods.makeUsingStub(stubsRoot, 'prisma/db.stub', { target })
  await codemods.makeUsingStub(stubsRoot, 'prisma/provider.stub', {})

  /**
   * Register `#prisma/*` subpath import alias
   */
  await codemods.addImportAlias('#prisma/*', './prisma/*.js')

  /**
   * Register provider, Ace commands, and copy `prisma/contract.json` into production builds
   */
  await codemods.updateRcFile((rcFile) => {
    rcFile.addProvider('#providers/prisma_provider')
    rcFile.addCommand('@adonisjs/prisma/commands')
    rcFile.addMetaFile('prisma/contract.json', false)
  })

  /**
   * Define DATABASE_URL environment variable and validation
   */
  await codemods.defineEnvVariables({
    DATABASE_URL: target.envUrl,
  })
  await codemods.defineEnvValidations({
    leadingComment: 'Variables for configuring Prisma',
    variables: {
      DATABASE_URL: 'Env.schema.string()',
    },
  })

  const packagesToInstall = [
    { name: target.pkg, isDevDependency: false },
    { name: 'temporal-polyfill', isDevDependency: false },
    { name: 'prisma', isDevDependency: true },
    ...target.extraPackages,
  ]

  if (shouldInstallPackages) {
    await codemods.installPackages(packagesToInstall)
  } else {
    await codemods.listPackagesToInstall(packagesToInstall)
  }
}
