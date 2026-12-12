import { BadRequestException } from '@nestjs/common';
import { createHash } from 'node:crypto';

const VOUCHER_CODE_PATTERN = /^PAPIKAPI-[A-Z0-9]{4}-[A-Z0-9]{4}$/;

export function normalizeVoucherCode(raw: string): string {
  const normalized = raw.trim().toUpperCase();
  if (!VOUCHER_CODE_PATTERN.test(normalized)) {
    throw new BadRequestException(
      'Invalid voucher format. Expected PAPIKAPI-XXXX-XXXX.',
    );
  }
  return normalized;
}

export function hashVoucherCode(normalizedCode: string): string {
  return createHash('sha256').update(normalizedCode).digest('hex');
}
