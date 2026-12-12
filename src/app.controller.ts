import { Controller, Get, Inject } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { AppService } from './app.service.js';
import { ApiConfigService } from './config/config.service.js';
import { PostgresService } from './database/postgres.service.js';

export interface HealthResponse {
  readonly status: string;
  readonly uptime: number;
  readonly db: 'ok' | 'unconfigured';
}

@Controller()
export class AppController {
  constructor(
    @Inject(AppService) private readonly appService: AppService,
    @Inject(ApiConfigService) private readonly configService: ApiConfigService,
    @Inject(PostgresService) private readonly postgresService: PostgresService,
  ) {}

  @Get()
  getRoot(): { message: string; timestamp: string; status: string } {
    return this.appService.getHello();
  }

  @Get('health')
  async getHealthRoot(): Promise<HealthResponse> {
    return this.buildHealth();
  }

  @Get('api/v1/health')
  async getHealth(): Promise<HealthResponse> {
    return this.buildHealth();
  }

  private async buildHealth(): Promise<HealthResponse> {
    let dbStatus: 'ok' | 'unconfigured' = 'unconfigured';
    if (this.configService.postgresUrl) {
      const db = await this.postgresService.getDb();
      await db.execute(sql`SELECT 1`);
      dbStatus = 'ok';
    }
    return {
      status: 'ok',
      uptime: process.uptime(),
      db: dbStatus,
    };
  }
}
