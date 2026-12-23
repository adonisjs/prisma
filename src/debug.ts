/*
 * @adonisjs/prisma
 *
 * (c) AdonisJS
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import { debuglog } from 'node:util'

/**
 * Debug logger instance for the AdonisJS Prisma package.
 * Set NODE_DEBUG=adonisjs:prisma environment variable to enable debug logging.
 */
export default debuglog('adonisjs:prisma')
