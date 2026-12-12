import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { CreditsController } from './credits.controller.js';
import { CreditsService } from './credits.service.js';
import {
  GOOGLE_PLAY_VERIFIER,
  GooglePlayApiVerifier,
} from './google-play-verifier.js';

@Module({
  imports: [DatabaseModule, AuthModule],
  controllers: [CreditsController],
  providers: [
    CreditsService,
    GooglePlayApiVerifier,
    {
      provide: GOOGLE_PLAY_VERIFIER,
      useExisting: GooglePlayApiVerifier,
    },
  ],
  exports: [CreditsService],
})
export class CreditsModule {}
