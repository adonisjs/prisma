import { defineConfig as ormConfig } from '@prisma/orm-mysql/config'
import { definePrismaConfig } from 'prisma/config'

export default definePrismaConfig({
  orm: ormConfig({
    contract: './contract.prisma',
  }),
})
