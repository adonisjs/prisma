/*
 * @adonisjs/prisma
 *
 * (c) AdonisJS
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import { symbols } from '@adonisjs/auth'
import { RuntimeException } from '@adonisjs/core/exceptions'
import type { ApplicationService } from '@adonisjs/core/types'

import debug from '../../../src/debug.ts'
import { isObject } from '../../../src/helpers.ts'
import type { PrimaryKey } from '../../../src/types.ts'
import { extractUserId } from '../helpers.ts'
import type { AuthServiceIdentityHooks, AuthServiceLoader } from '../types.ts'

/**
 * Base class shared by all Prisma auth user providers.
 * Lazily imports and caches the application's auth service, resolving
 * classes through the AdonisJS IoC container when available.
 */
export class BasePrismaUserProvider<
  Service extends AuthServiceIdentityHooks<any, any>,
  User extends object,
> {
  declare [symbols.PROVIDER_REAL_USER]: User

  /**
   * Cached auth service instance
   */
  #service?: Service

  /**
   * Optional AdonisJS application reference used for container DI
   */
  #app?: ApplicationService

  /**
   * Creates a new BasePrismaUserProvider instance
   *
   * @param serviceLoader - Lazy import returning the auth service class or instance
   * @param app - Optional AdonisJS application instance for resolving service dependencies
   */
  constructor(
    protected serviceLoader: AuthServiceLoader<Service>,
    app?: ApplicationService
  ) {
    this.#app = app
  }

  /**
   * Lazily imports, instantiates, and caches the application auth service.
   * Re-imports on every call when running under HMR.
   */
  protected async getService(): Promise<Service> {
    if (this.#service && !('hot' in import.meta)) {
      return this.#service
    }

    debug('loading Prisma auth service')
    const imported = await this.serviceLoader()
    const exported = imported?.default

    if (!exported) {
      throw new RuntimeException(
        'Invalid auth service module. Export a service class or instance as the default export'
      )
    }

    if (typeof exported === 'function') {
      const ServiceClass = exported as new (...args: any[]) => Service
      this.#service = this.#app ? await this.#app.container.make(ServiceClass) : new ServiceClass()
    } else {
      this.#service = exported
    }

    return this.#service
  }

  /**
   * Extracts and validates the primary key from a user record using the
   * service's `getId` or `identifierKey` hook (defaults to `"id"`).
   */
  protected getUserId(service: Service, user: User): PrimaryKey {
    return extractUserId<User, PrimaryKey>(user, {
      identifierKey: service.identifierKey ? String(service.identifierKey) : undefined,
      getId: service.getId ? (record) => service.getId!(record) : undefined,
      context: 'authentication',
    })
  }

  /**
   * Creates an adapter user for the `@adonisjs/auth` guard.
   *
   * @param user - The user record returned by Prisma
   */
  async createUserForGuard(user: User): Promise<{ getId(): PrimaryKey; getOriginal(): User }> {
    const service = await this.getService()
    if (!isObject(user)) {
      throw new RuntimeException('Invalid user object. Expected a plain user record from Prisma')
    }

    const self = this
    return {
      getId() {
        return self.getUserId(service, user)
      },
      getOriginal() {
        return user
      },
    }
  }
}
