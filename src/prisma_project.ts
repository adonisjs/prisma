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
import type { BaseCommand } from '@adonisjs/core/ace'
import type { ApplicationService } from '@adonisjs/core/types'

import { TARGETS } from '../configure.ts'
import type { PrismaModelDefinition, PrismaProjectInfo } from './types.ts'

/**
 * Inspects a project's `prisma.config.ts` and syncs PSL models into its
 * Prisma contract file. Used by module setup scripts without requiring any
 * optional peer dependencies.
 */
export class PrismaProject {
  readonly #app: ApplicationService
  readonly #logger: BaseCommand['logger']

  constructor(app: ApplicationService, logger: BaseCommand['logger']) {
    this.#app = app
    this.#logger = logger
  }

  /**
   * Detects the configured Prisma target, ORM prefix, and contract path from `prisma.config.ts`
   */
  async detect(): Promise<PrismaProjectInfo> {
    let contents = ''
    try {
      contents = await readFile(this.#app.makePath('prisma.config.ts'), 'utf8')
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
   * Creates or updates the project's Prisma contract with the required models.
   * For TypeScript contracts (`.ts`), prints the model definitions instead.
   */
  async syncModels(
    models: readonly PrismaModelDefinition[],
    project?: PrismaProjectInfo
  ): Promise<void> {
    const { target, contractRelativePath } = project ?? (await this.detect())

    if (contractRelativePath.endsWith('.ts')) {
      this.#logger.info(
        `Detected TypeScript contract at "${contractRelativePath}". Add these models to your contract:`
      )
      for (const model of models) {
        this.#logger.log(model.tsDefinition ?? model.definition)
      }
      return
    }

    const contractPath = this.#app.makePath(contractRelativePath)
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
      this.#logger.action(`create ${contractRelativePath}`).succeeded()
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
    this.#logger.action(`update ${contractRelativePath}`).succeeded()
  }
}
