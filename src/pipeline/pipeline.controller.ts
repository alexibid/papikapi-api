import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Inject,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { GoogleAuthGuard } from '../auth/google-auth.guard.js';
import { GoogleSub } from '../auth/google-sub.decorator.js';
import {
  type BuildKitPayload,
  type BuildKitResponse,
  KitBuilderService,
} from './kit-builder.service.js';
import { PipelineConfig, PipelineService } from './pipeline.service.js';

function extractIdempotencyKey(
  headerValue: string | string[] | undefined,
  bodyKey: unknown,
): string {
  const rawHeader = Array.isArray(headerValue) ? headerValue[0] : headerValue;
  const candidate =
    typeof rawHeader === 'string' && rawHeader.trim().length > 0
      ? rawHeader
      : bodyKey;
  if (typeof candidate !== 'string' || candidate.trim().length === 0) {
    throw new BadRequestException('Idempotency-Key is required.');
  }
  return candidate.trim();
}

export interface PipelineStepOutline {
  readonly id: string;
  readonly name: string;
  readonly label: string;
  readonly expectedSeconds: number | null;
}

export interface PipelineStageOutline {
  readonly stage: string;
  readonly steps: readonly PipelineStepOutline[];
}

@ApiTags('pipeline')
@Controller('api/v1/pipeline')
export class PipelineController {
  constructor(
    @Inject(PipelineService) private readonly pipelineService: PipelineService,
    @Inject(KitBuilderService) private readonly kitBuilderService: KitBuilderService,
  ) {}

  @Post('build-kit')
  @UseGuards(GoogleAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Run Stages 3-5 in an ephemeral workspace and return the GLB, A4 PDF, and assembly plan' })
  buildKit(
    @GoogleSub() sub: string,
    @Headers('idempotency-key') idempotencyHeader: string | string[] | undefined,
    @Body() payload: BuildKitPayload,
  ): Promise<BuildKitResponse> {
    const idempotencyKey = extractIdempotencyKey(
      idempotencyHeader,
      payload?.idempotencyKey,
    );
    return this.kitBuilderService.buildKit(payload, {
      sub,
      idempotencyKey,
    });
  }

  @Get('config')
  @ApiOperation({ summary: 'The full active pipeline configuration' })
  getConfig(): PipelineConfig {
    return this.pipelineService.getConfig();
  }

  @Get('stages')
  @ApiOperation({ summary: 'The stages and their steps, in running order' })
  getStages(): readonly PipelineStageOutline[] {
    return this.pipelineService.getStages().map((stage) => ({
      stage: stage.stage,
      steps: stage.steps.map((step) => ({
        id: step.id,
        name: step.name,
        label: step.label ?? step.name,
        expectedSeconds: typeof step['expected_seconds'] === 'number' ? step['expected_seconds'] : null,
      })),
    }));
  }
}
