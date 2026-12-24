import { assert } from '@japa/assert'
import { snapshot } from '@japa/snapshot'
import { fileSystem } from '@japa/file-system'
import { expectTypeOf } from '@japa/expect-type'
import { configure, processCLIArgs, run } from '@japa/runner'

processCLIArgs(process.argv.splice(2))
configure({
  suites: [
    {
      name: 'auth',
      files: ['tests/auth/**/*.spec.ts'],
    },
    {
      name: 'limiter',
      files: ['tests/limiter/**/*.spec.ts'],
    },
    {
      name: 'cli',
      files: ['tests/cli/**/*.spec.ts'],
    },
  ],
  plugins: [assert(), fileSystem(), expectTypeOf(), snapshot()],
})

run()
