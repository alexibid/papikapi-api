import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Inject,
  NotFoundException,
  Param,
  Post,
  Query,
  Res,
  Sse,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { map, Observable } from 'rxjs';
import { GoogleAuthGuard } from '../auth/google-auth.guard.js';
import { GoogleSub } from '../auth/google-sub.decorator.js';
import {
  GenerateAlternativesPayload,
  GeneratorService,
  SynthesizePayload,
} from './generator.service.js';
import { ProgressEvent, ProgressService } from './progress/progress.service.js';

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

@Controller()
export class GeneratorController {
  constructor(
    @Inject(GeneratorService) private readonly generatorService: GeneratorService,
    @Inject(ProgressService) private readonly progressService: ProgressService,
  ) {}

  @Post('api/v1/generator/alternatives')
  @UseGuards(GoogleAuthGuard)
  @HttpCode(HttpStatus.OK)
  async generateAlternativesV1(
    @GoogleSub() sub: string,
    @Headers('idempotency-key') idempotencyHeader: string | string[] | undefined,
    @Body() payload: GenerateAlternativesPayload,
  ) {
    const idempotencyKey = extractIdempotencyKey(
      idempotencyHeader,
      payload?.idempotencyKey,
    );
    return this.generatorService.generateAlternatives(payload, {
      sub,
      idempotencyKey,
    });
  }

  @Post('api/v1/generator/synthesize')
  @UseGuards(GoogleAuthGuard)
  @HttpCode(HttpStatus.OK)
  async synthesizeV1(
    @GoogleSub() sub: string,
    @Headers('idempotency-key') idempotencyHeader: string | string[] | undefined,
    @Body() payload: SynthesizePayload,
  ) {
    const idempotencyKey = extractIdempotencyKey(
      idempotencyHeader,
      payload?.idempotencyKey,
    );
    return this.generatorService.synthesize(payload, {
      sub,
      idempotencyKey,
    });
  }

  @Get('api/v1/generator/progress/:id/latest')
  getLatestProgress(@Param('id') id: string) {
    const latest = this.progressService.getCurrentEvent(id);
    if (!latest) {
      throw new NotFoundException(`No progress found for job '${id}'`);
    }
    return latest;
  }

  @Sse('api/v1/generator/progress/:id')
  streamProgressV1(@Param('id') id: string): Observable<{ data: ProgressEvent }> {
    return this.progressService.getStream(id).pipe(
      map((event) => ({ data: event })),
    );
  }

  @Post('api/creator/generate')
  @UseGuards(GoogleAuthGuard)
  @HttpCode(HttpStatus.OK)
  async generateLegacy(
    @GoogleSub() sub: string,
    @Headers('idempotency-key') idempotencyHeader: string | string[] | undefined,
    @Body() payload: GenerateAlternativesPayload,
  ) {
    const idempotencyKey = extractIdempotencyKey(
      idempotencyHeader,
      payload?.idempotencyKey,
    );
    return this.generatorService.generateAlternatives(payload, {
      sub,
      idempotencyKey,
    });
  }

  @Post('api/creator/pick')
  @UseGuards(GoogleAuthGuard)
  @HttpCode(HttpStatus.OK)
  async pickLegacy(
    @GoogleSub() sub: string,
    @Headers('idempotency-key') idempotencyHeader: string | string[] | undefined,
    @Body() payload: SynthesizePayload,
  ) {
    const idempotencyKey = extractIdempotencyKey(
      idempotencyHeader,
      payload?.idempotencyKey,
    );
    return this.generatorService.synthesize(payload, {
      sub,
      idempotencyKey,
    });
  }

  @Get('api/creator/progress')
  streamProgressLegacy(
    @Query('id') id: string,
    @Res() res: Response,
  ): void {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    res.write(': connected\n\n');

    const subscription = this.progressService.getStream(id || '').subscribe({
      next: (event) => {
        res.write(`data: ${JSON.stringify(event)}\n\n`);
      },
      error: (err) => {
        res.write(`data: ${JSON.stringify({ state: 'failed', message: err.message })}\n\n`);
      },
    });

    res.on('close', () => {
      subscription.unsubscribe();
    });
  }
}
