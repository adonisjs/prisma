/*
 * @adonisjs/prisma
 *
 * (c) AdonisJS
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import { test } from '@japa/runner'
import { errors } from '@adonisjs/auth'
import { base64 } from '@adonisjs/core/helpers'
import { BasicAuthGuard } from '@adonisjs/auth/basic_auth'

import { BasicAuthPrismaUserProvider } from '../../../modules/auth/main.ts'
import {
  createDatabase,
  createEmitter,
  createHttpContext,
  getHasher,
  uniqueEmail,
} from '../../helpers.ts'

test.group('Basic auth user provider | Prisma', () => {
  test('authenticate valid credentials and reject invalid ones via BasicAuthGuard', async ({
    assert,
  }) => {
    const { users } = await createDatabase()
    const hash = getHasher()

    class AuthService {
      async verifyCredentials(email: string, password: string) {
        if (password === 'db-error') {
          throw new Error('database offline')
        }

        const user = await users.where({ email }).first()
        if (!user || !(await hash.verify(user.password, password))) {
          throw new errors.E_INVALID_CREDENTIALS('Invalid credentials')
        }

        return user
      }
    }

    const provider = new BasicAuthPrismaUserProvider({
      service: async () => ({ default: AuthService }),
    })

    const email = uniqueEmail()
    const created = await users.create({
      email,
      fullName: 'Virk',
      password: await hash.make('secret'),
    })

    const validGuard = new BasicAuthGuard(
      'basic',
      createHttpContext(`Basic ${base64.encode(`${email}:secret`)}`),
      createEmitter(),
      provider
    )
    const authenticated = await validGuard.authenticate()
    assert.equal(authenticated.id, created.id)

    const invalidGuard = new BasicAuthGuard(
      'basic',
      createHttpContext(`Basic ${base64.encode(`${email}:wrong`)}`),
      createEmitter(),
      provider
    )
    assert.isFalse(await invalidGuard.check())

    const errorGuard = new BasicAuthGuard(
      'basic',
      createHttpContext(`Basic ${base64.encode(`${email}:db-error`)}`),
      createEmitter(),
      provider
    )
    await assert.rejects(() => errorGuard.authenticate(), /database offline/)
  })
})
