import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import {
  creditAccountsTable,
  creditLedgerTable,
  creditPurchasesTable,
} from '../database/postgres-schema.js';
import type { PostgresTransaction } from './generation-credits.js';

const GOOGLE_PLAY_PROVIDER = 'google_play';
const PURCHASE_STATUS_PURCHASED = 'PURCHASED';
const PURCHASE_STATUS_VOIDED = 'VOIDED';
const PURCHASE_REASON = 'PURCHASE';
const PURCHASE_VOID_REASON = 'PURCHASE_VOID';

export interface ConfirmGooglePlayPurchaseInput {
  readonly productId: string;
  readonly purchaseToken: string;
  readonly packageName: string;
}

export function normalizeGooglePlayPurchaseInput(
  input: ConfirmGooglePlayPurchaseInput,
): ConfirmGooglePlayPurchaseInput {
  const productId = input.productId.trim();
  const purchaseToken = input.purchaseToken.trim();
  const packageName = input.packageName.trim();
  if (
    productId.length === 0 ||
    purchaseToken.length === 0 ||
    packageName.length === 0
  ) {
    throw new BadRequestException(
      'productId, purchaseToken, and packageName are required.',
    );
  }
  return { productId, purchaseToken, packageName };
}

export interface GooglePlayPurchaseRequest {
  readonly sub: string;
  readonly productId: string;
  readonly purchaseToken: string;
  readonly credits: number;
}

export interface ConfirmPurchaseResult {
  readonly balance: number;
  readonly creditsAdded: number;
  readonly alreadyProcessed: boolean;
}

export interface GooglePlayVoidRequest {
  readonly purchaseToken: string;
  readonly expectedSub?: string;
}

export interface VoidPurchaseResult {
  readonly balance: number;
  readonly creditsDeducted: number;
  readonly alreadyVoided: boolean;
}

export async function applyGooglePlayPurchase(
  tx: PostgresTransaction,
  request: GooglePlayPurchaseRequest,
): Promise<ConfirmPurchaseResult> {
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

  const [existingPurchase] = await tx
    .select()
    .from(creditPurchasesTable)
    .where(
      and(
        eq(creditPurchasesTable.provider, GOOGLE_PLAY_PROVIDER),
        eq(creditPurchasesTable.externalTxId, request.purchaseToken),
      ),
    )
    .for('update');

  if (existingPurchase) {
    if (existingPurchase.sub !== request.sub) {
      throw new ForbiddenException(
        'Purchase token belongs to a different account.',
      );
    }
    return {
      balance: account.balance,
      creditsAdded: 0,
      alreadyProcessed: true,
    };
  }

  await tx.insert(creditPurchasesTable).values({
    sub: request.sub,
    provider: GOOGLE_PLAY_PROVIDER,
    externalTxId: request.purchaseToken,
    productId: request.productId,
    credits: request.credits,
    status: PURCHASE_STATUS_PURCHASED,
    createdAt: now,
  });

  const [updated] = await tx
    .update(creditAccountsTable)
    .set({
      balance: sql`${creditAccountsTable.balance} + ${request.credits}`,
      updatedAt: now,
    })
    .where(eq(creditAccountsTable.sub, request.sub))
    .returning({ balance: creditAccountsTable.balance });
  if (!updated) {
    throw new Error('Failed to update credit account.');
  }

  await tx.insert(creditLedgerTable).values({
    sub: request.sub,
    delta: request.credits,
    balanceAfter: updated.balance,
    reason: PURCHASE_REASON,
    referenceId: request.purchaseToken,
    createdAt: now,
  });

  return {
    balance: updated.balance,
    creditsAdded: request.credits,
    alreadyProcessed: false,
  };
}

export async function applyGooglePlayVoid(
  tx: PostgresTransaction,
  request: GooglePlayVoidRequest,
): Promise<VoidPurchaseResult> {
  const now = new Date();
  const [purchase] = await tx
    .select()
    .from(creditPurchasesTable)
    .where(
      and(
        eq(creditPurchasesTable.provider, GOOGLE_PLAY_PROVIDER),
        eq(creditPurchasesTable.externalTxId, request.purchaseToken),
      ),
    )
    .for('update');

  if (!purchase) {
    throw new NotFoundException('Purchase not found.');
  }

  if (request.expectedSub !== undefined && purchase.sub !== request.expectedSub) {
    throw new ForbiddenException(
      'Purchase token belongs to a different account.',
    );
  }

  const [account] = await tx
    .select()
    .from(creditAccountsTable)
    .where(eq(creditAccountsTable.sub, purchase.sub))
    .for('update');
  if (!account) {
    throw new NotFoundException('Credit account not found.');
  }

  if (purchase.status === PURCHASE_STATUS_VOIDED) {
    return {
      balance: account.balance,
      creditsDeducted: 0,
      alreadyVoided: true,
    };
  }

  const creditsDeducted = Math.min(account.balance, purchase.credits);
  const newBalance = Math.max(0, account.balance - creditsDeducted);

  await tx
    .update(creditPurchasesTable)
    .set({ status: PURCHASE_STATUS_VOIDED })
    .where(eq(creditPurchasesTable.id, purchase.id));

  await tx
    .update(creditAccountsTable)
    .set({ balance: newBalance, updatedAt: now })
    .where(eq(creditAccountsTable.sub, purchase.sub));

  await tx.insert(creditLedgerTable).values({
    sub: purchase.sub,
    delta: -creditsDeducted,
    balanceAfter: newBalance,
    reason: PURCHASE_VOID_REASON,
    referenceId: request.purchaseToken,
    createdAt: now,
  });

  return {
    balance: newBalance,
    creditsDeducted,
    alreadyVoided: false,
  };
}
