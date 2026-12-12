import { BadGatewayException, BadRequestException, Inject, Injectable, Logger } from '@nestjs/common';
import { ApiConfigService } from '../config/config.service.js';
import { CreditsService, GENERATION_CREDIT_COST } from '../credits/credits.service.js';
import { ModelsService } from '../models/models.service.js';
import { PipelineService } from '../pipeline/pipeline.service.js';
import { type CreatorIdentity, loadCreatorService } from './creator-service.port.js';
import { ImageService } from './image/image.service.js';
import { ProgressService } from './progress/progress.service.js';
import { RunPodService } from './runpod/runpod.service.js';

export interface FigureDisplayNamesPayload {
  readonly pt: string;
  readonly en: string;
}

export interface GenerateAlternativesPayload {
  readonly prompt: string;
  readonly id?: string;
  readonly idempotencyKey?: string;
  readonly displayName?: FigureDisplayNamesPayload;
  readonly images?: readonly string[];
}

export interface SynthesizePayload {
  readonly id: string;
  readonly pick: number | string;
  readonly idempotencyKey?: string;
  readonly sheetBase64?: string;
  readonly image?: string;
}

export interface GenerationAuthContext {
  readonly sub: string;
  readonly idempotencyKey: string;
}

@Injectable()
export class GeneratorService {
  private readonly logger = new Logger(GeneratorService.name);
  private readonly inFlightJobs = new Map<string, Promise<unknown>>();
  private readonly completedJobs = new Map<string, unknown>();

  constructor(
    @Inject(ApiConfigService) private readonly configService: ApiConfigService,
    @Inject(PipelineService) private readonly pipelineService: PipelineService,
    @Inject(ModelsService) private readonly modelsService: ModelsService,
    @Inject(ImageService) private readonly imageService: ImageService,
    @Inject(RunPodService) private readonly runpodService: RunPodService,
    @Inject(ProgressService) private readonly progressService: ProgressService,
    @Inject(CreditsService) private readonly creditsService: CreditsService,
  ) {}

  public async generateAlternatives(
    payload: GenerateAlternativesPayload,
    context: GenerationAuthContext,
  ) {
    if (!payload.prompt || payload.prompt.trim().length === 0) {
      throw new BadRequestException('Prompt is required');
    }

    return this.runIdempotent('alternatives', context, async () => {
      await this.creditsService.deductForGeneration(context.sub, context.idempotencyKey, GENERATION_CREDIT_COST);
      let cleanName: string | undefined;
      try {
        const identity = await this.resolveIdentity(payload);
        cleanName = identity.id;
        this.progressService.begin(cleanName, ['s1-step-1']);
        this.progressService.report(cleanName, 's1-step-1', 'Composing prompt and calling FLUX worker...');

        const endpointId = this.resolveEndpointId(
          's1-step-1',
          'RUNPOD_FLUX_ENDPOINT_ID',
          'RunPod FLUX endpoint ID not configured. Please set RUNPOD_FLUX_ENDPOINT_ID.',
        );
        const referenceImages = Array.isArray(payload.images) && payload.images.length > 0
          ? payload.images.map((img) => this.imageService.dataUrlToBuffer(img).buffer.toString('base64'))
          : [];
        const result = await this.runpodService.execute<
          { prompt: string; reference_images?: string[]; num_images?: number },
          { image: string; lora?: string; seeds?: number[] }
        >(endpointId, { prompt: payload.prompt, reference_images: referenceImages, num_images: 6 });

        if (!result.output?.image) {
          throw new BadGatewayException('Worker completed but returned no image data');
        }
        this.progressService.finish(cleanName, 'Alternatives generated successfully');
        return {
          success: true,
          id: cleanName,
          displayName: identity.displayName,
          mimeType: 'image/jpeg' as const,
          imageBase64: result.output.image,
          executionTimeSec: result.executionTimeSec,
        };
      } catch (err) {
        if (cleanName) {
          this.progressService.fail(cleanName, (err as Error).message);
        }
        await this.safeRefund(context);
        throw err;
      }
    });
  }

  public async synthesize(payload: SynthesizePayload, context: GenerationAuthContext) {
    if (!payload.id) {
      throw new BadRequestException('Figure id is required');
    }
    const cleanName = this.configService.cleanName(payload.id);
    const pick = Number(payload.pick);
    if (isNaN(pick) || pick < 1 || pick > 6) {
      throw new BadRequestException('Pick must be an integer between 1 and 6');
    }

    return this.runIdempotent('synthesize', context, async () => {
      await this.creditsService.deductForGeneration(context.sub, context.idempotencyKey, GENERATION_CREDIT_COST);
      this.progressService.begin(cleanName, ['s1-step-2', 's2-step-2']);
      try {
        this.progressService.report(cleanName, 's1-step-2', `Cropping alternative #${pick}...`);
        const sheetBuffer = this.resolveSheetBuffer(cleanName, payload);
        const croppedArt = await this.imageService.cropCell(sheetBuffer, { columns: 3, rows: 2, pickIndex: pick });
        this.progressService.report(cleanName, 's2-step-2', 'Reconstructing 3D mesh via TRELLIS...');

        const trellisEndpointId = this.resolveEndpointId(
          's2-step-2',
          'RUNPOD_TRELLIS_ENDPOINT_ID',
          'RunPod TRELLIS endpoint ID not configured. Please set RUNPOD_TRELLIS_ENDPOINT_ID.',
        );
        const trellisResult = await this.runpodService.execute<
          { image: string; seed?: number },
          { glb: string; seed?: number }
        >(trellisEndpointId, { image: croppedArt.toString('base64') });

        if (!trellisResult.output?.glb) {
          throw new BadGatewayException('TRELLIS worker completed but returned no GLB data');
        }
        this.progressService.finish(cleanName, '3D model synthesized successfully');
        return {
          success: true,
          id: cleanName,
          pick,
          modelMimeType: 'model/gltf-binary' as const,
          modelBase64: trellisResult.output.glb,
          artMimeType: 'image/jpeg' as const,
          artBase64: croppedArt.toString('base64'),
        };
      } catch (err) {
        this.progressService.fail(cleanName, (err as Error).message);
        await this.safeRefund(context);
        throw err;
      }
    });
  }

  private runIdempotent<T>(
    stage: string,
    context: GenerationAuthContext,
    work: () => Promise<T>,
  ): Promise<T> {
    const key = `${context.sub}:${stage}:${context.idempotencyKey}`;
    if (this.completedJobs.has(key)) {
      return Promise.resolve(this.completedJobs.get(key) as T);
    }
    const inFlight = this.inFlightJobs.get(key);
    if (inFlight) {
      return inFlight as Promise<T>;
    }
    const promise = work().then(
      (result) => {
        this.completedJobs.set(key, result);
        this.inFlightJobs.delete(key);
        return result;
      },
      (err: unknown) => {
        this.inFlightJobs.delete(key);
        throw err;
      },
    );
    this.inFlightJobs.set(key, promise);
    return promise;
  }

  private async safeRefund(context: GenerationAuthContext): Promise<void> {
    try {
      await this.creditsService.refundGeneration(
        context.sub,
        context.idempotencyKey,
        GENERATION_CREDIT_COST,
      );
    } catch (refundErr: unknown) {
      const msg = refundErr instanceof Error ? refundErr.message : 'Unknown refund error';
      this.logger.error(`Credit refund failed for ${context.sub}: ${msg}`);
    }
  }

  private async resolveIdentity(
    payload: GenerateAlternativesPayload,
  ): Promise<CreatorIdentity> {
    try {
      const CreatorService = await loadCreatorService();
      return CreatorService.resolveIdentity(payload);
    } catch (err) {
      this.logger.warn(
        `CreatorService identity resolution fallback: ${(err as Error).message}`,
      );
      const fallbackId =
        this.configService.cleanName(payload.id || payload.prompt) || 'figure';
      return {
        id: fallbackId,
        displayName: payload.displayName,
      };
    }
  }

  private resolveSheetBuffer(
    cleanName: string,
    payload: SynthesizePayload,
  ): Buffer {
    const inlineSheet =
      typeof payload.sheetBase64 === 'string' &&
      payload.sheetBase64.trim().length > 0
        ? payload.sheetBase64
        : payload.image;
    if (typeof inlineSheet === 'string' && inlineSheet.trim().length > 0) {
      return this.imageService.dataUrlToBuffer(inlineSheet).buffer;
    }
    return this.modelsService.getSheet(cleanName).buffer;
  }

  private resolveEndpointId(
    stepId: string,
    defaultEnvKey: string,
    missingMessage: string,
  ): string {
    let endpointId = '';
    try {
      const step = this.pipelineService.getStep(stepId);
      const envKey =
        (step.serverless?.['env_endpoint_key'] as string) || defaultEnvKey;
      endpointId = this.runpodService.getEndpointId(envKey);
    } catch (err) {
      this.logger.warn(
        `Could not read endpoint ID for ${stepId}: ${(err as Error).message}`,
      );
    }
    if (!endpointId) {
      throw new Error(missingMessage);
    }
    return endpointId;
  }
}
