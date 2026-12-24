/*
 * @adonisjs/prisma
 *
 * (c) AdonisJS
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import { PrismaProject } from '../../src/prisma_project.ts'
import type { PrismaModelDefinition, PrismaSetupContext } from '../../src/types.ts'
import { stubsRoot } from '../../stubs/main.ts'

const RATE_LIMIT_MODEL: PrismaModelDefinition = {
  name: 'RateLimit',
  definition: `model RateLimit {
  key    String  @id
  points Int     @default(0)
  expire BigInt?
}`,
  tsDefinition: `const RateLimit = model('RateLimit', {
  fields: {
    key: field.column(type.String()).id(),
    points: field.column(type.Int()).default(0),
    expire: field.column(type.BigInt()).optional(),
  },
})`,
}

/**
 * Programmatically configures `@adonisjs/limiter` for a Prisma project.
 * Does not import `@adonisjs/limiter`, so it can run before peer dependencies are installed.
 */
export async function setupLimiter(context: PrismaSetupContext): Promise<void> {
  const { app, codemods, logger } = context
  const project = new PrismaProject(app, logger)
  const info = await project.detect()

  await codemods.makeUsingStub(stubsRoot, 'limiter/config.stub', {
    ormPrefix: info.ormPrefix,
  })
  await codemods.makeUsingStub(stubsRoot, 'limiter/start.stub', {})

  await codemods.updateRcFile((rcFile) => {
    rcFile.addProvider('@adonisjs/limiter/limiter_provider')
  })

  await codemods.defineEnvVariables({
    LIMITER_STORE: 'database',
  })

  await codemods.defineEnvValidations({
    leadingComment: 'Variables for configuring the limiter package',
    variables: {
      LIMITER_STORE: `Env.schema.enum(['database', 'memory'] as const)`,
    },
  })

  await project.syncModels([RATE_LIMIT_MODEL], info)
}
