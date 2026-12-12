import {
  type CanActivate,
  type ExecutionContext,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { OAuth2Client } from 'google-auth-library';
import { ApiConfigService } from '../config/config.service.js';

export const GOOGLE_TOKEN_VERIFIER = Symbol('GOOGLE_TOKEN_VERIFIER');

export interface GoogleTokenVerifier {
  verifyIdToken(idToken: string): Promise<{ sub: string }>;
}

export interface AuthenticatedUser {
  readonly sub: string;
}

export interface AuthenticatedRequest {
  readonly headers?: Readonly<Record<string, string | string[] | undefined>>;
  user?: AuthenticatedUser;
}

@Injectable()
export class GoogleOAuthTokenVerifier implements GoogleTokenVerifier {
  private readonly client = new OAuth2Client();

  constructor(
    @Inject(ApiConfigService)
    private readonly configService: ApiConfigService,
  ) {}

  async verifyIdToken(idToken: string): Promise<{ sub: string }> {
    const audiences = [...this.configService.googleClientIds];
    if (audiences.length === 0) {
      throw new UnauthorizedException('Google authentication is not configured.');
    }
    try {
      const ticket = await this.client.verifyIdToken({
        idToken,
        audience: audiences,
      });
      const payload = ticket.getPayload();
      const sub = payload?.sub?.trim();
      if (!sub) {
        throw new UnauthorizedException('Google ID token is missing subject.');
      }
      return { sub };
    } catch (error: unknown) {
      if (error instanceof UnauthorizedException) {
        throw error;
      }
      throw new UnauthorizedException('Invalid Google ID token.');
    }
  }
}

function extractBearerToken(request: AuthenticatedRequest): string {
  const header = request.headers?.['authorization'];
  if (typeof header !== 'string') {
    throw new UnauthorizedException('Missing Google session.');
  }
  const trimmed = header.trim();
  const match = /^Bearer\s+(\S+)$/i.exec(trimmed);
  if (!match || !match[1]) {
    throw new UnauthorizedException('Invalid Google session.');
  }
  return match[1];
}

@Injectable()
export class GoogleAuthGuard implements CanActivate {
  constructor(
    @Inject(GOOGLE_TOKEN_VERIFIER)
    private readonly tokenVerifier: GoogleTokenVerifier,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const token = extractBearerToken(request);
    try {
      const verified = await this.tokenVerifier.verifyIdToken(token);
      const sub = verified.sub.trim();
      if (!sub) {
        throw new UnauthorizedException('Invalid Google session.');
      }
      request.user = { sub };
      return true;
    } catch (error: unknown) {
      if (error instanceof UnauthorizedException) {
        throw error;
      }
      throw new UnauthorizedException('Invalid Google session.');
    }
  }
}
