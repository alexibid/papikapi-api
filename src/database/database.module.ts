import { Module } from '@nestjs/common';
import { ConfigModule } from '../config/config.module.js';
import { DRIZZLE_DB, databaseProviders } from './database.provider.js';
import { PostgresService } from './postgres.service.js';

@Module({
  imports: [ConfigModule],
  providers: [...databaseProviders, PostgresService],
  exports: [DRIZZLE_DB, PostgresService],
})
export class DatabaseModule {}
