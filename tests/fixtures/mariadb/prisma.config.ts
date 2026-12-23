import { defineConfig as ormConfig } from '@prisma/orm-mariadb/config'
import { definePrismaConfig } from 'prisma/config'

export default definePrismaConfig({
  orm: ormConfig({
    contract: './contract.prisma',
  }),
})
