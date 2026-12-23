import { configPkg } from '@adonisjs/eslint-config'

export default configPkg({
  ignores: ['tests/fixtures/**/contract.d.ts', 'tmp/**'],
})
