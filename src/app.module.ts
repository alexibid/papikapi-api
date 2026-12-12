import { Module } from '@nestjs/common';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { AuthModule } from './auth/auth.module.js';
import { ConfigModule } from './config/config.module.js';
import { CreditsModule } from './credits/credits.module.js';
import { DatabaseModule } from './database/database.module.js';
import { BehaviourModule } from './behaviour/behaviour.module.js';
import { GeneratorModule } from './generator/generator.module.js';
import { ManifestsModule } from './manifests/manifests.module.js';
import { ModelsModule } from './models/models.module.js';
import { PipelineModule } from './pipeline/pipeline.module.js';

@Module({
  imports: [
    ConfigModule,
    DatabaseModule,
    AuthModule,
    CreditsModule,
    BehaviourModule,
    PipelineModule,
    ModelsModule,
    GeneratorModule,
    ManifestsModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
