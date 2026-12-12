import {
  HttpException,
  HttpStatus,
  NotFoundException,
} from '@nestjs/common';
import { and, eq, gte, sql } from 'drizzle-orm';
import {
  creditAccountsTable,
  creditLedgerTable,
} from '../database/postgres-schema.js';
import type { PostgresDatabase } from '../database/postgres.service.js';

export const GENERATION_CREDIT_COST = 1;
const GENERATE_DEBIT_REASON = 'GENERATE_DEBIT';
const GENERATE_REFUND_REASON = 'GENERATE_REFUND';

export interface GenerationCreditResult {
  readonly balance: number;
  readonly debited: boolean;
}

export interface GenerationRefundResult {
  readonly balance: number;
  readonly refunded: boolean;
}

export interface GenerationLedgerRequest {
  readonly sub: string;
  readonly idempotencyKey: string;
  readonly cost: number;
}

export type PostgresTransaction = Parameters<
  Parameters<PostgresDatabase['transaction']>[0]
>[0];

async function findGenerationLedgerEntry(
  tx: PostgresTransaction,
  request: GenerationLedgerRequest,
  reason: string,
): Promise<{ readonly id: string } | undefined> {
  const [entry] = await tx
    .select({ id: creditLedgerTable.id })
    .from(creditLedgerTable)
    .where(
      and(
        eq(creditLedgerTable.sub, request.sub),
        eq(creditLedgerTable.reason, reason),
        eq(creditLedgerTable.referenceId, request.idempotencyKey),
      ),
    );
  return entry;
}

export async function applyGenerationDeduction(
  tx: PostgresTransaction,
  request: GenerationLedgerRequest,
): Promise<GenerationCreditResult> {
  const now = new Date();
  await tx
    .insert(creditAccountsTable)
    .values({ sub: request.sub, balance: 0 })
    .onConflictDoNothing({ target: creditAccountsTable.sub });

  const [account] = await tx
    .select()
    .from(creditAccountsTable)
    .where(eq(creditAccountsTable.sub, request.sub))
    .for('update');
  if (!account) {
    throw new Error('Failed to load credit account.');
  }

  const existingDebit = await findGenerationLedgerEntry(
    tx,
    request,
    GENERATE_DEBIT_REASON,
  );
  if (existingDebit) {
    return { balance: account.balance, debited: false };
  }

  const [updated] = await tx
    .update(creditAccountsTable)
    .set({
      balance: sql`${creditAccountsTable.balance} - ${request.cost}`,
      updatedAt: now,
    })
    .where(
      and(
        eq(creditAccountsTable.sub, request.sub),
        gte(creditAccountsTable.balance, request.cost),
      ),
    )
    .returning({ balance: creditAccountsTable.balance });

  if (!updated) {
    throw new HttpException('Insufficient credits.', HttpStatus.PAYMENT_REQUIRED);
  }

  await tx.insert(creditLedgerTable).values({
    sub: request.sub,
    delta: -request.cost,
    balanceAfter: updated.balance,
    reason: GENERATE_DEBIT_REASON,
    referenceId: request.idempotencyKey,
    createdAt: now,
  });

  return { balance: updated.balance, debited: true };
}

export async function applyGenerationRefund(
  tx: PostgresTransaction,
  request: GenerationLedgerRequest,
): Promise<GenerationRefundResult> {
  const now = new Date();
  const [account] = await tx
    .select()
    .from(creditAccountsTable)
    .where(eq(creditAccountsTable.sub, request.sub))
    .for('update');
  if (!account) {
    throw new NotFoundException('Credit account not found.');
  }

  const existingDebit = await findGenerationLedgerEntry(
    tx,
    request,
    GENERATE_DEBIT_REASON,
  );
  if (!existingDebit) {
    throw new NotFoundException('Generation debit record not found.');
  }

  const existingRefund = await findGenerationLedgerEntry(
    tx,
    request,
    GENERATE_REFUND_REASON,
  );
  if (existingRefund) {
    return { balance: account.balance, refunded: false };
  }

  const [updated] = await tx
    .update(creditAccountsTable)
    .set({
      balance: sql`${creditAccountsTable.balance} + ${request.cost}`,
      updatedAt: now,
    })
    .where(eq(creditAccountsTable.sub, request.sub))
    .returning({ balance: creditAccountsTable.balance });
  if (!updated) {
    throw new Error('Failed to update credit account.');
  }

  await tx.insert(creditLedgerTable).values({
    sub: request.sub,
    delta: request.cost,
    balanceAfter: updated.balance,
    reason: GENERATE_REFUND_REASON,
    referenceId: request.idempotencyKey,
    createdAt: now,
  });

  return { balance: updated.balance, refunded: true };
}
