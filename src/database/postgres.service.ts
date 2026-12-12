import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { ApiConfigService } from '../config/config.service.js';
import * as pgSchema from './postgres-schema.js';

export type PostgresDatabase = NodePgDatabase<typeof pgSchema>;

const SCHEMA_DDL = `
CREATE TABLE IF NOT EXISTS credit_accounts (
  sub TEXT PRIMARY KEY,
  balance INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS credit_ledger (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sub TEXT NOT NULL REFERENCES credit_accounts(sub) ON DELETE CASCADE,
  delta INTEGER NOT NULL,
  balance_after INTEGER NOT NULL,
  reason TEXT NOT NULL,
  reference_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS credit_ledger_sub_reason_reference_idx
  ON credit_ledger (sub, reason, reference_id);

CREATE TABLE IF NOT EXISTS vouchers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code_hash TEXT NOT NULL UNIQUE,
  credits INTEGER NOT NULL,
  max_redemptions INTEGER NOT NULL DEFAULT 1,
  redemption_count INTEGER NOT NULL DEFAULT 0,
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS voucher_redemptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  voucher_id UUID NOT NULL REFERENCES vouchers(id) ON DELETE CASCADE,
  sub TEXT NOT NULL REFERENCES credit_accounts(sub) ON DELETE CASCADE,
  credits INTEGER NOT NULL,
  redeemed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS voucher_redemptions_voucher_sub_idx
  ON voucher_redemptions (voucher_id, sub);

CREATE TABLE IF NOT EXISTS credit_purchases (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sub TEXT NOT NULL REFERENCES credit_accounts(sub) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  external_tx_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  credits INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'PURCHASED',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS credit_purchases_provider_external_tx_idx
  ON credit_purchases (provider, external_tx_id);
`;

@Injectable()
export class PostgresService implements OnModuleDestroy {
  private pool: Pool | undefined;
  private dbPromise: Promise<PostgresDatabase> | undefined;

  constructor(
    @Inject(ApiConfigService)
    private readonly configService: ApiConfigService,
  ) {}

  async getDb(): Promise<PostgresDatabase> {
    if (!this.dbPromise) {
      this.dbPromise = this.initialize().catch((error: unknown) => {
        this.dbPromise = undefined;
        throw error;
      });
    }
    return this.dbPromise;
  }

  async ensureSchema(pool: Pool): Promise<void> {
    await pool.query(SCHEMA_DDL);
  }

  async onModuleDestroy(): Promise<void> {
    if (this.pool) {
      await this.pool.end();
      this.pool = undefined;
      this.dbPromise = undefined;
    }
  }

  private async initialize(): Promise<PostgresDatabase> {
    const connectionString = this.configService.postgresUrl;
    if (!connectionString) {
      throw new Error('Postgres connection URL is not configured.');
    }
    const pool = new Pool({ connectionString });
    try {
      await this.ensureSchema(pool);
      this.pool = pool;
      return drizzle(pool, { schema: pgSchema });
    } catch (error: unknown) {
      await pool.end();
      throw error;
    }
  }
}
