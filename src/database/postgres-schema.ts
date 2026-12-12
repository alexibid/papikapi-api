import {
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

export const creditAccountsTable = pgTable('credit_accounts', {
  sub: text('sub').primaryKey(),
  balance: integer('balance').notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const creditLedgerTable = pgTable(
  'credit_ledger',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    sub: text('sub')
      .notNull()
      .references(() => creditAccountsTable.sub, { onDelete: 'cascade' }),
    delta: integer('delta').notNull(),
    balanceAfter: integer('balance_after').notNull(),
    reason: text('reason').notNull(),
    referenceId: text('reference_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('credit_ledger_sub_reason_reference_idx').on(
      table.sub,
      table.reason,
      table.referenceId,
    ),
  ],
);

export const vouchersTable = pgTable('vouchers', {
  id: uuid('id').defaultRandom().primaryKey(),
  codeHash: text('code_hash').notNull().unique(),
  credits: integer('credits').notNull(),
  maxRedemptions: integer('max_redemptions').notNull().default(1),
  redemptionCount: integer('redemption_count').notNull().default(0),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const voucherRedemptionsTable = pgTable(
  'voucher_redemptions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    voucherId: uuid('voucher_id')
      .notNull()
      .references(() => vouchersTable.id, { onDelete: 'cascade' }),
    sub: text('sub')
      .notNull()
      .references(() => creditAccountsTable.sub, { onDelete: 'cascade' }),
    credits: integer('credits').notNull(),
    redeemedAt: timestamp('redeemed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('voucher_redemptions_voucher_sub_idx').on(table.voucherId, table.sub),
  ],
);

export const creditPurchasesTable = pgTable(
  'credit_purchases',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    sub: text('sub')
      .notNull()
      .references(() => creditAccountsTable.sub, { onDelete: 'cascade' }),
    provider: text('provider').notNull(),
    externalTxId: text('external_tx_id').notNull(),
    productId: text('product_id').notNull(),
    credits: integer('credits').notNull(),
    status: text('status').notNull().default('PURCHASED'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('credit_purchases_provider_external_tx_idx').on(
      table.provider,
      table.externalTxId,
    ),
  ],
);
