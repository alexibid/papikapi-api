import {
  Inject,
  Injectable,
  UnauthorizedException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { GoogleAuth } from 'google-auth-library';
import { ApiConfigService } from '../config/config.service.js';

export const GOOGLE_PLAY_VERIFIER = Symbol('GOOGLE_PLAY_VERIFIER');

const ANDROID_PUBLISHER_SCOPE =
  'https://www.googleapis.com/auth/androidpublisher';
const ANDROID_PUBLISHER_BASE_URL =
  'https://androidpublisher.googleapis.com/androidpublisher/v3/applications';

export interface GooglePlayPurchaseVerificationInput {
  readonly packageName: string;
  readonly productId: string;
  readonly purchaseToken: string;
}

export interface GooglePlayProductPurchase {
  readonly purchaseState: number;
  readonly consumptionState?: number;
  readonly acknowledgementState?: number;
  readonly orderId?: string;
}

export interface GooglePlayVerifier {
  verifyProductPurchase(
    input: GooglePlayPurchaseVerificationInput,
  ): Promise<GooglePlayProductPurchase>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isGooglePlayProductPurchase(
  value: unknown,
): value is GooglePlayProductPurchase {
  if (!isRecord(value)) {
    return false;
  }
  if (typeof value['purchaseState'] !== 'number') {
    return false;
  }
  if (
    value['consumptionState'] !== undefined &&
    typeof value['consumptionState'] !== 'number'
  ) {
    return false;
  }
  if (
    value['acknowledgementState'] !== undefined &&
    typeof value['acknowledgementState'] !== 'number'
  ) {
    return false;
  }
  if (value['orderId'] !== undefined && typeof value['orderId'] !== 'string') {
    return false;
  }
  return true;
}

function parseServiceAccountCredentials(
  rawJson: string | undefined,
): Record<string, unknown> {
  if (!rawJson) {
    throw new UnauthorizedException(
      'Google Play service account credentials are not configured.',
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new UnauthorizedException(
      'Google Play service account credentials are invalid.',
    );
  }
  if (!isRecord(parsed)) {
    throw new UnauthorizedException(
      'Google Play service account credentials are invalid.',
    );
  }
  return parsed;
}

function buildVerificationUrl(input: GooglePlayPurchaseVerificationInput): string {
  return (
    `${ANDROID_PUBLISHER_BASE_URL}/${encodeURIComponent(input.packageName)}` +
    `/purchases/products/${encodeURIComponent(input.productId)}` +
    `/tokens/${encodeURIComponent(input.purchaseToken)}`
  );
}

@Injectable()
export class GooglePlayApiVerifier implements GooglePlayVerifier {
  constructor(
    @Inject(ApiConfigService)
    private readonly configService: ApiConfigService,
  ) {}

  async verifyProductPurchase(
    input: GooglePlayPurchaseVerificationInput,
  ): Promise<GooglePlayProductPurchase> {
    const credentials = parseServiceAccountCredentials(
      this.configService.googlePlayServiceAccountJson,
    );
    const accessToken = await this.fetchAccessToken(credentials);
    const url = buildVerificationUrl(input);

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      });
    } catch {
      throw new UnprocessableEntityException(
        'Google Play purchase verification request failed.',
      );
    }

    if (!response.ok) {
      throw new UnprocessableEntityException(
        'Google Play purchase verification failed.',
      );
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new UnprocessableEntityException(
        'Invalid Google Play verification response.',
      );
    }

    if (!isGooglePlayProductPurchase(payload)) {
      throw new UnprocessableEntityException(
        'Invalid Google Play verification response.',
      );
    }

    return payload;
  }

  private async fetchAccessToken(
    credentials: Record<string, unknown>,
  ): Promise<string> {
    try {
      const auth = new GoogleAuth({
        credentials,
        scopes: [ANDROID_PUBLISHER_SCOPE],
      });
      const client = await auth.getClient();
      const tokenResponse = await client.getAccessToken();
      const token = tokenResponse.token;
      if (!token) {
        throw new UnauthorizedException(
          'Failed to obtain Google Play access token.',
        );
      }
      return token;
    } catch (error: unknown) {
      if (error instanceof UnauthorizedException) {
        throw error;
      }
      throw new UnauthorizedException(
        'Failed to authenticate with Google Play.',
      );
    }
  }
}
