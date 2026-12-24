/*
 * @adonisjs/prisma
 *
 * (c) AdonisJS
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import string from '@adonisjs/core/helpers/string'
import { BaseCommand, args, flags } from '@adonisjs/core/ace'

import type { AuthGuardName } from '../src/types.ts'
import { AUTH_GUARDS, setupAuth } from '../modules/auth/setup.ts'
import { setupLimiter } from '../modules/limiter/setup.ts'

const KNOWN_INTEGRATIONS = ['auth', 'limiter'] as const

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

  async #resolveAuthGuard(): Promise<AuthGuardName | null> {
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

    if (!AUTH_GUARDS.includes(selectedGuard as AuthGuardName)) {
      this.logger.error(
        `The selected guard "${selectedGuard}" is invalid. Select one from: ${string.sentence([
          ...AUTH_GUARDS,
        ])}`
      )
      this.exitCode = 1
      return null
    }

    return selectedGuard as AuthGuardName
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

    const codemods = await this.createCodemods()
    codemods.overwriteExisting = this.force === true
    const context = { app: this.app, codemods, logger: this.logger }

    if (selectedIntegration === 'auth') {
      const guard = await this.#resolveAuthGuard()
      if (!guard) {
        return
      }
      await setupAuth({ ...context, guard })
    } else if (selectedIntegration === 'limiter') {
      await setupLimiter(context)
    }
  }
}
