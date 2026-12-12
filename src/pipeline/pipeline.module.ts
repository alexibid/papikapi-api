import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { KitBuilderService } from './kit-builder.service.js';
import { PipelineController } from './pipeline.controller.js';
import { PipelineService } from './pipeline.service.js';

@Module({
  imports: [DatabaseModule, AuthModule],
  controllers: [PipelineController],
  providers: [PipelineService, KitBuilderService],
  exports: [PipelineService, KitBuilderService],
})
export class PipelineModule {}
