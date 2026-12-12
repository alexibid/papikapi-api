import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { ApiConfigService } from '../config/config.service.js';
import {
  creditAccountsTable,
  creditLedgerTable,
  voucherRedemptionsTable,
  vouchersTable,
} from '../database/postgres-schema.js';
import { PostgresService } from '../database/postgres.service.js';
import {
  applyGenerationDeduction,
  applyGenerationRefund,
  GENERATION_CREDIT_COST,
  type GenerationCreditResult,
  type GenerationLedgerRequest,
  type GenerationRefundResult,
  type PostgresTransaction,
} from './generation-credits.js';
import {
  GOOGLE_PLAY_VERIFIER,
  type GooglePlayVerifier,
} from './google-play-verifier.js';
import {
  applyGooglePlayPurchase,
  applyGooglePlayVoid,
  type ConfirmGooglePlayPurchaseInput,
  type ConfirmPurchaseResult,
  normalizeGooglePlayPurchaseInput,
  type VoidPurchaseResult,
} from './purchase-credits.js';
import { hashVoucherCode, normalizeVoucherCode } from './voucher-code.js';

export {
  GENERATION_CREDIT_COST,
  type GenerationCreditResult,
  type GenerationRefundResult,
} from './generation-credits.js';
export type {
  ConfirmGooglePlayPurchaseInput,
  ConfirmPurchaseResult,
  VoidPurchaseResult,
} from './purchase-credits.js';

export interface CreditBalanceResult {
  readonly balance: number;
}

export interface RedeemVoucherResult {
  readonly balance: number;
  readonly creditsAdded: number;
}

@Injectable()
export class CreditsService {
  constructor(
    @Inject(PostgresService)
    private readonly postgresService: PostgresService,
    @Inject(ApiConfigService)
    private readonly configService: ApiConfigService,
    @Inject(GOOGLE_PLAY_VERIFIER)
    private readonly googlePlayVerifier: GooglePlayVerifier,
  ) {}

  async getBalance(sub: string): Promise<CreditBalanceResult> {
    const db = await this.postgresService.getDb();
    await db
      .insert(creditAccountsTable)
      .values({ sub, balance: 0 })
      .onConflictDoNothing({ target: creditAccountsTable.sub });

    const [account] = await db
      .select({ balance: creditAccountsTable.balance })
      .from(creditAccountsTable)
      .where(eq(creditAccountsTable.sub, sub));

    return { balance: account ? account.balance : 0 };
  }

  async redeemVoucher(
    sub: string,
    rawCode: string,
  ): Promise<RedeemVoucherResult> {
    const normalizedCode = normalizeVoucherCode(rawCode);
    const codeHash = hashVoucherCode(normalizedCode);
    const db = await this.postgresService.getDb();

    return db.transaction(async (tx) =>
      this.applyVoucherRedemption(tx, sub, codeHash),
    );
  }

  async deductForGeneration(
    sub: string,
    idempotencyKey: string,
    cost = GENERATION_CREDIT_COST,
  ): Promise<GenerationCreditResult> {
    const request = this.validateGenerationRequest(sub, idempotencyKey, cost);
    const db = await this.postgresService.getDb();

    return db.transaction(async (tx) =>
      applyGenerationDeduction(tx, request),
    );
  }

  async refundGeneration(
    sub: string,
    idempotencyKey: string,
    cost = GENERATION_CREDIT_COST,
  ): Promise<GenerationRefundResult> {
    const request = this.validateGenerationRequest(sub, idempotencyKey, cost);
    const db = await this.postgresService.getDb();

    return db.transaction(async (tx) =>
      applyGenerationRefund(tx, request),
    );
  }

  async confirmGooglePlayPurchase(
    sub: string,
    input: ConfirmGooglePlayPurchaseInput,
  ): Promise<ConfirmPurchaseResult> {
    const normalized = normalizeGooglePlayPurchaseInput(input);
    const configuredPackageName = this.configService.googlePlayPackageName;
    if (!configuredPackageName || normalized.packageName !== configuredPackageName) {
      throw new ForbiddenException('Invalid Google Play package name.');
    }

    const credits = this.configService.googlePlayProductCredits[normalized.productId];
    if (credits === undefined) {
      throw new BadRequestException('Unknown productId.');
    }

    const verification = await this.googlePlayVerifier.verifyProductPurchase(
      normalized,
    );
    if (verification.purchaseState !== 0) {
      throw new UnprocessableEntityException(
        'Google Play purchase is not in purchased state.',
      );
    }

    const db = await this.postgresService.getDb();
    return db.transaction(async (tx) =>
      applyGooglePlayPurchase(tx, {
        sub,
        productId: normalized.productId,
        purchaseToken: normalized.purchaseToken,
        credits,
      }),
    );
  }

  async processRefundedPurchase(
    purchaseToken: string,
    expectedSub?: string,
  ): Promise<VoidPurchaseResult> {
    const trimmedToken = purchaseToken.trim();
    if (trimmedToken.length === 0) {
      throw new BadRequestException('purchaseToken is required.');
    }
    const db = await this.postgresService.getDb();
    return db.transaction(async (tx) =>
      applyGooglePlayVoid(tx, {
        purchaseToken: trimmedToken,
        expectedSub,
      }),
    );
  }

  private validateGenerationRequest(
    sub: string,
    idempotencyKey: string,
    cost: number,
  ): GenerationLedgerRequest {
    const trimmedKey = idempotencyKey.trim();
    if (trimmedKey.length === 0) {
      throw new BadRequestException('Idempotency-Key is required.');
    }
    if (!Number.isInteger(cost) || cost <= 0) {
      throw new BadRequestException('Credit cost must be a positive integer.');
    }
    return { sub, idempotencyKey: trimmedKey, cost };
  }

  private async applyVoucherRedemption(
    tx: PostgresTransaction,
    sub: string,
    codeHash: string,
  ): Promise<RedeemVoucherResult> {
    const now = new Date();

    await tx
      .insert(creditAccountsTable)
      .values({ sub, balance: 0 })
      .onConflictDoNothing({ target: creditAccountsTable.sub });

    const [account] = await tx
      .select()
      .from(creditAccountsTable)
      .where(eq(creditAccountsTable.sub, sub))
      .for('update');

    if (!account) {
      throw new Error('Failed to load credit account.');
    }

    const [voucher] = await tx
      .select()
      .from(vouchersTable)
      .where(eq(vouchersTable.codeHash, codeHash))
      .for('update');

    if (!voucher) {
      throw new NotFoundException('Voucher not found.');
    }

    if (voucher.expiresAt !== null && voucher.expiresAt.getTime() <= now.getTime()) {
      throw new BadRequestException('Voucher has expired.');
    }

    const [existingRedemption] = await tx
      .select({ id: voucherRedemptionsTable.id })
      .from(voucherRedemptionsTable)
      .where(
        and(
          eq(voucherRedemptionsTable.voucherId, voucher.id),
          eq(voucherRedemptionsTable.sub, sub),
        ),
      );

    if (existingRedemption) {
      throw new ConflictException(
        'Voucher has already been redeemed by this account.',
      );
    }

    if (voucher.redemptionCount >= voucher.maxRedemptions) {
      throw new ConflictException('Voucher has already been redeemed.');
    }

    const newBalance = account.balance + voucher.credits;

    await tx
      .update(vouchersTable)
      .set({ redemptionCount: voucher.redemptionCount + 1 })
      .where(eq(vouchersTable.id, voucher.id));

    await tx.insert(voucherRedemptionsTable).values({
      voucherId: voucher.id,
      sub,
      credits: voucher.credits,
      redeemedAt: now,
    });

    await tx
      .update(creditAccountsTable)
      .set({ balance: newBalance, updatedAt: now })
      .where(eq(creditAccountsTable.sub, sub));

    await tx.insert(creditLedgerTable).values({
      sub,
      delta: voucher.credits,
      balanceAfter: newBalance,
      reason: 'voucher_redemption',
      referenceId: voucher.id,
      createdAt: now,
    });

    return {
      balance: newBalance,
      creditsAdded: voucher.credits,
    };
  }
}
