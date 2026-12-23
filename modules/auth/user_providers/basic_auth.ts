/*
 * @adonisjs/prisma
 *
 * (c) AdonisJS
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import { errors } from '@adonisjs/auth'
import { RuntimeException } from '@adonisjs/core/exceptions'
import type { ApplicationService } from '@adonisjs/core/types'
import type {
  BasicAuthGuardUser,
  BasicAuthUserProviderContract,
} from '@adonisjs/auth/types/basic_auth'

import { BasePrismaUserProvider } from './base.ts'
import type {
  BasicAuthPrismaUserProviderOptions,
  BasicAuthServiceContract,
  InferAuthServiceUser,
} from '../types.ts'

/**
 * HTTP Basic auth user provider backed by an application Prisma auth service.
 */
export class BasicAuthPrismaUserProvider<
  Service extends BasicAuthServiceContract<any, any>,
  User extends object = InferAuthServiceUser<Service>,
>
  extends BasePrismaUserProvider<Service, User>
  implements BasicAuthUserProviderContract<User>
{
  constructor(
    protected options: BasicAuthPrismaUserProviderOptions<Service>,
    app?: ApplicationService
  ) {
    super(options.service, app)
  }

  /**
   * Verifies HTTP Basic credentials via the application's auth service.
   * Returns `null` for invalid credentials and lets operational errors propagate.
   *
   * @param uid - The username or user identifier from the Basic auth header
   * @param password - The plaintext password from the Basic auth header
   */
  async verifyCredentials(uid: string, password: string): Promise<BasicAuthGuardUser<User> | null> {
    const service = await this.getService()
    if (typeof service.verifyCredentials !== 'function') {
      throw new RuntimeException(
        'Cannot verify credentials. Make sure the auth service defines a "verifyCredentials" method'
      )
    }

    try {
      const user = await service.verifyCredentials(uid, password)
      if (!user) {
        return null
      }

      return this.createUserForGuard(user)
    } catch (error) {
      if (error instanceof errors.E_INVALID_CREDENTIALS) {
        return null
      }
      throw error
    }
  }
}
