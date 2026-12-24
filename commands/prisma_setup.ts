/*
 * @adonisjs/prisma
 *
 * (c) AdonisJS
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import { dirname } from 'node:path'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import string from '@adonisjs/core/helpers/string'
import { BaseCommand, args, flags } from '@adonisjs/core/ace'

import { TARGETS } from '../configure.ts'
import { stubsRoot } from '../stubs/main.ts'

const KNOWN_INTEGRATIONS = ['auth', 'limiter'] as const
const KNOWN_GUARDS = ['session', 'access_tokens', 'basic_auth'] as const

type GuardName = (typeof KNOWN_GUARDS)[number]
type TargetConfig = (typeof TARGETS)[keyof typeof TARGETS]

const RATE_LIMIT_MODEL = `model RateLimit {
  key    String  @id
  points Int     @default(0)
  expire BigInt?
}`

const USER_MODEL = `model User {
  id       Int     @id @default(autoincrement())
  fullName String?
  email    String  @unique
  password String
}`

const REMEMBER_ME_TOKEN_MODEL = `model RememberMeToken {
  id          Int      @id @default(autoincrement())
  tokenableId Int
  user        User     @relation(fields: [tokenableId], references: [id], onDelete: Cascade)
  hash        String
  createdAt   DateTime
  updatedAt   DateTime
  expiresAt   DateTime

  @@index([tokenableId])
}`

const ACCESS_TOKEN_MODEL = `model AccessToken {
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
}`

export default class PrismaSetup extends BaseCommand {
  static commandName = 'prisma:setup'
  static description = 'Configure an AdonisJS package integration with Prisma'

  @args.string({
    description: 'Integration to configure (e.g. auth, limiter)',
    required: false,
  })
  declare integration?: string

  @flags.string({
    description: 'Auth guard to configure (session, access_tokens, basic_auth)',
  })
  declare guard?: string

  @flags.boolean({
    description: 'Forcefully overwrite existing files',
  })
  declare force?: boolean

  /**
   * Detects the configured Prisma target and contract path from `prisma.config.ts`
   */
  async #detectPrismaProject(): Promise<{
    target: TargetConfig
    ormPrefix: string
    contractRelativePath: string
  }> {
    let contents = ''
    try {
      contents = await readFile(this.app.makePath('prisma.config.ts'), 'utf8')
    } catch {
      return {
        target: TARGETS.postgres,
        ormPrefix: 'db.orm.public',
        contractRelativePath: 'prisma/contract.prisma',
      }
    }

    const target =
      Object.values(TARGETS).find((candidate) => contents.includes(candidate.pkg)) ??
      TARGETS.postgres

    const ormPrefix = target.id === 'postgres' ? 'db.orm.public' : 'db.orm'

    const directMatch = contents.match(/\bcontract\s*:\s*['"]([^'"]+)['"]/)
    const objectMatch = contents.match(/\bcontract\s*:\s*\{[^}]*\bpath\s*:\s*['"]([^'"]+)['"]/)
    const rawPath = directMatch?.[1] ?? objectMatch?.[1] ?? 'prisma/contract.prisma'
    const contractRelativePath = rawPath.replace(/^\.\//, '')

    return { target, ormPrefix, contractRelativePath }
  }

  /**
   * Returns the auth PSL model definitions needed for a guard
   */
  #getAuthModels(guard: GuardName): Array<{ name: string; definition: string }> {
    const models: Array<{ name: string; definition: string }> = [
      { name: 'User', definition: USER_MODEL },
    ]
    if (guard === 'session') {
      models.push({ name: 'RememberMeToken', definition: REMEMBER_ME_TOKEN_MODEL })
    }
    if (guard === 'access_tokens') {
      models.push({ name: 'AccessToken', definition: ACCESS_TOKEN_MODEL })
    }
    return models
  }

  /**
   * Creates or updates the Prisma contract file with required models.
   * For TypeScript contracts (`.ts`), prints the required model definitions instead.
   */
  async #syncModels(
    models: Array<{ name: string; definition: string }>,
    target: TargetConfig,
    contractRelativePath: string
  ): Promise<void> {
    if (contractRelativePath.endsWith('.ts')) {
      this.logger.info(
        `Detected TypeScript contract at "${contractRelativePath}". Add these models to your contract:`
      )
      for (const model of models) {
        this.logger.log(model.definition)
      }
      return
    }

    const contractPath = this.app.makePath(contractRelativePath)
    let existing: string | null = null

    try {
      existing = await readFile(contractPath, 'utf8')
    } catch (error: any) {
      if (error?.code !== 'ENOENT') {
        throw error
      }
    }

    if (existing === null) {
      const capabilities = target.capabilities.map((cap) => `  ${cap}`).join('\n')
      const header = `// use prisma-8\n\ncapabilities {\n${capabilities}\n}`
      const contents = `${header}\n\n${models.map((m) => m.definition).join('\n\n')}\n`

      await mkdir(dirname(contractPath), { recursive: true })
      await writeFile(contractPath, contents, 'utf8')
      this.logger.action(`create ${contractRelativePath}`).succeeded()
      return
    }

    const missing = models.filter(
      (model) => !new RegExp(`\\bmodel\\s+${model.name}\\b`).test(existing!)
    )
    if (missing.length === 0) {
      return
    }

    const separator = existing.endsWith('\n\n') ? '' : existing.endsWith('\n') ? '\n' : '\n\n'
    const appended = missing.map((m) => m.definition).join('\n\n')
    await writeFile(contractPath, `${existing}${separator}${appended}\n`, 'utf8')
    this.logger.action(`update ${contractRelativePath}`).succeeded()
  }

  /**
   * Configures `@adonisjs/auth` with `@adonisjs/prisma/auth`
   */
  async #setupAuth(): Promise<void> {
    let selectedGuard = this.guard

    if (selectedGuard === undefined) {
      selectedGuard = await this.prompt.choice(
        'Select the auth guard you want to use',
        [
          { name: 'session', message: 'Session' },
          { name: 'access_tokens', message: 'Opaque access tokens' },
          { name: 'basic_auth', message: 'Basic Auth' },
        ],
        {
          validate(value) {
            return !!value
          },
        }
      )
    }

    if (!KNOWN_GUARDS.includes(selectedGuard as GuardName)) {
      this.logger.error(
        `The selected guard "${selectedGuard}" is invalid. Select one from: ${string.sentence([
          ...KNOWN_GUARDS,
        ])}`
      )
      this.exitCode = 1
      return
    }

    const guard = selectedGuard as GuardName
    const { target, ormPrefix, contractRelativePath } = await this.#detectPrismaProject()
    const codemods = await this.createCodemods()
    codemods.overwriteExisting = this.force === true

    /**
     * Publish config/auth.ts and app/services/auth_service.ts
     */
    await codemods.makeUsingStub(stubsRoot, 'auth/config.stub', { guard })
    await codemods.makeUsingStub(stubsRoot, 'auth/service.stub', {
      guard,
      ormPrefix,
      clientOrmPrefix: ormPrefix.replace(/^db\./, 'client.'),
    })

    /**
     * Publish auth middleware
     */
    await codemods.makeUsingStub(stubsRoot, 'auth/middleware/auth.stub', {
      entity: this.app.generators.createEntity('auth'),
    })

    if (guard === 'session') {
      await codemods.makeUsingStub(stubsRoot, 'auth/middleware/guest.stub', {
        entity: this.app.generators.createEntity('guest'),
      })
      await codemods.makeUsingStub(stubsRoot, 'auth/middleware/silent_auth.stub', {
        entity: this.app.generators.createEntity('silent_auth'),
      })
    }

    /**
     * Register auth service provider and middleware
     */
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

    /**
     * Create or update the Prisma contract with required auth models
     */
    await this.#syncModels(this.#getAuthModels(guard), target, contractRelativePath)
  }

  /**
   * Configures `@adonisjs/limiter` with `@adonisjs/prisma/limiter`
   */
  async #setupLimiter(): Promise<void> {
    const { target, ormPrefix, contractRelativePath } = await this.#detectPrismaProject()
    const codemods = await this.createCodemods()
    codemods.overwriteExisting = this.force === true

    /**
     * Publish config/limiter.ts and start/limiter.ts
     */
    await codemods.makeUsingStub(stubsRoot, 'limiter/config.stub', { ormPrefix })
    await codemods.makeUsingStub(stubsRoot, 'limiter/start.stub', {})

    /**
     * Register limiter service provider
     */
    await codemods.updateRcFile((rcFile) => {
      rcFile.addProvider('@adonisjs/limiter/limiter_provider')
    })

    /**
     * Define LIMITER_STORE env variable and validation
     */
    await codemods.defineEnvVariables({
      LIMITER_STORE: 'database',
    })

    await codemods.defineEnvValidations({
      leadingComment: 'Variables for configuring the limiter package',
      variables: {
        LIMITER_STORE: `Env.schema.enum(['database', 'memory'] as const)`,
      },
    })

    /**
     * Create or update the Prisma contract with the RateLimit model
     */
    await this.#syncModels(
      [{ name: 'RateLimit', definition: RATE_LIMIT_MODEL }],
      target,
      contractRelativePath
    )
  }

  async run(): Promise<void> {
    let selectedIntegration = this.integration

    if (selectedIntegration === undefined) {
      selectedIntegration = await this.prompt.choice(
        'Select the integration you want to configure',
        [...KNOWN_INTEGRATIONS],
        {
          validate(value) {
            return !!value
          },
        }
      )
    }

    if (!KNOWN_INTEGRATIONS.includes(selectedIntegration as (typeof KNOWN_INTEGRATIONS)[number])) {
      this.logger.error(
        `Invalid integration "${selectedIntegration}". Supported integrations are: ${string.sentence(
          [...KNOWN_INTEGRATIONS]
        )}`
      )
      this.exitCode = 1
      return
    }

    if (selectedIntegration === 'auth') {
      await this.#setupAuth()
    } else if (selectedIntegration === 'limiter') {
      await this.#setupLimiter()
    }
  }
}
