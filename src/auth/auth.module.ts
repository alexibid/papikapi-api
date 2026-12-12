import { Module } from '@nestjs/common';
import { ConfigModule } from '../config/config.module.js';
import {
  GOOGLE_TOKEN_VERIFIER,
  GoogleAuthGuard,
  GoogleOAuthTokenVerifier,
} from './google-auth.guard.js';

@Module({
  imports: [ConfigModule],
  providers: [
    GoogleOAuthTokenVerifier,
    {
      provide: GOOGLE_TOKEN_VERIFIER,
      useExisting: GoogleOAuthTokenVerifier,
    },
    GoogleAuthGuard,
  ],
  exports: [GOOGLE_TOKEN_VERIFIER, GoogleAuthGuard],
})
export class AuthModule {}
