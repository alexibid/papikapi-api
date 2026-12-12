import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { GoogleAuthGuard } from '../auth/google-auth.guard.js';
import { GoogleSub } from '../auth/google-sub.decorator.js';
import {
  type ConfirmGooglePlayPurchaseInput,
  type ConfirmPurchaseResult,
  type CreditBalanceResult,
  CreditsService,
  type RedeemVoucherResult,
  type VoidPurchaseResult,
} from './credits.service.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readRequiredString(
  record: Record<string, unknown>,
  field: string,
): string {
  const value = record[field];
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new BadRequestException(`${field} is required.`);
  }
  return value.trim();
}

function extractGooglePlayPurchaseInput(
  body: unknown,
): ConfirmGooglePlayPurchaseInput {
  if (!isRecord(body)) {
    throw new BadRequestException(
      'productId, purchaseToken, and packageName are required.',
    );
  }
  return {
    productId: readRequiredString(body, 'productId'),
    purchaseToken: readRequiredString(body, 'purchaseToken'),
    packageName: readRequiredString(body, 'packageName'),
  };
}

function extractPurchaseToken(body: unknown): string {
  if (!isRecord(body)) {
    throw new BadRequestException('purchaseToken is required.');
  }
  return readRequiredString(body, 'purchaseToken');
}

function extractVoucherCode(body: unknown): string {
  if (typeof body !== 'object' || body === null || !('code' in body)) {
    throw new BadRequestException('Voucher code is required.');
  }
  const { code } = body;
  if (typeof code !== 'string' || code.trim().length === 0) {
    throw new BadRequestException('Voucher code is required.');
  }
  return code;
}

@ApiTags('credits')
@ApiBearerAuth()
@Controller('api/v1/credits')
@UseGuards(GoogleAuthGuard)
export class CreditsController {
  constructor(
    @Inject(CreditsService)
    private readonly creditsService: CreditsService,
  ) {}

  @Get('balance')
  getBalance(@GoogleSub() sub: string): Promise<CreditBalanceResult> {
    return this.creditsService.getBalance(sub);
  }

  @Post('vouchers/redeem')
  @HttpCode(HttpStatus.OK)
  redeemVoucher(
    @GoogleSub() sub: string,
    @Body() body: unknown,
  ): Promise<RedeemVoucherResult> {
    const code = extractVoucherCode(body);
    return this.creditsService.redeemVoucher(sub, code);
  }

  @Post('purchase/google-play')
  @HttpCode(HttpStatus.OK)
  confirmGooglePlayPurchase(
    @GoogleSub() sub: string,
    @Body() body: unknown,
  ): Promise<ConfirmPurchaseResult> {
    const input = extractGooglePlayPurchaseInput(body);
    return this.creditsService.confirmGooglePlayPurchase(sub, input);
  }

  @Post('purchase/google-play/void')
  @HttpCode(HttpStatus.OK)
  voidGooglePlayPurchase(
    @GoogleSub() sub: string,
    @Body() body: unknown,
  ): Promise<VoidPurchaseResult> {
    const purchaseToken = extractPurchaseToken(body);
    return this.creditsService.processRefundedPurchase(purchaseToken, sub);
  }
}
