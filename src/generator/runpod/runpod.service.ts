import {
  BadGatewayException,
  GatewayTimeoutException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface RunPodJobResult<T> {
  id: string;
  status: 'COMPLETED' | 'FAILED' | 'IN_PROGRESS' | 'IN_QUEUE';
  output?: T;
  error?: string;
  executionTimeSec: number;
}

@Injectable()
export class RunPodService {
  private readonly logger = new Logger(RunPodService.name);
  private cachedApiKey: string | null = null;

  public getApiKey(): string {
    if (this.cachedApiKey) return this.cachedApiKey;

    const envKey = process.env['RUNPOD_API_KEY'];
    if (envKey && envKey.trim().length > 0) {
      this.cachedApiKey = envKey.trim();
      return this.cachedApiKey;
    }

    const envPath = join(process.cwd(), '.env');
    if (existsSync(envPath)) {
      const content = readFileSync(envPath, 'utf8');
      for (const line of content.split('\n')) {
        const trimmed = line.trim();
        if (trimmed.startsWith('RUNPOD_API_KEY=')) {
          const val = trimmed.slice('RUNPOD_API_KEY='.length).trim().replace(/^["']|["']$/g, '');
          if (val) {
            this.cachedApiKey = val;
            return this.cachedApiKey;
          }
        }
      }
    }

    throw new Error('RUNPOD_API_KEY not configured in environment or .env');
  }

  public getEndpointId(envKeyName: string, defaultId?: string): string {
    const envVal = process.env[envKeyName];
    if (envVal && envVal.trim().length > 0) {
      return envVal.trim();
    }
    if (defaultId) return defaultId.trim();
    throw new Error(`RunPod serverless endpoint ID '${envKeyName}' is missing.`);
  }

  public async execute<TInput extends Record<string, unknown>, TOutput>(
    endpointId: string,
    input: TInput,
    options?: { timeoutMs?: number; pollIntervalMs?: number },
  ): Promise<RunPodJobResult<TOutput>> {
    const apiKey = this.getApiKey();
    const cleanEndpoint = endpointId.trim();
    const runUrl = `https://api.runpod.ai/v2/${cleanEndpoint}/run`;
    const pollInterval = options?.pollIntervalMs ?? 2000;
    const timeout = options?.timeoutMs ?? 180000;

    const startTime = Date.now();
    this.logger.log(`Submitting job to RunPod endpoint ${cleanEndpoint}...`);

    const initialResponse = await this.fetchWithTimeout(
      runUrl,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({ input }),
      },
      timeout,
    );

    if (!initialResponse.ok) {
      const errText = await initialResponse.text().catch(() => 'Unknown network error');
      throw new BadGatewayException(`RunPod error (${initialResponse.status}): ${errText}`);
    }

    const initialData = (await initialResponse.json()) as { id: string; status: string; output?: TOutput; error?: string };

    if (initialData.status === 'FAILED') {
      throw new BadGatewayException(`RunPod job ${initialData.id} failed: ${initialData.error || 'Unknown worker error'}`);
    }

    if (initialData.status === 'COMPLETED' && initialData.output !== undefined) {
      const duration = Math.round(((Date.now() - startTime) / 1000) * 100) / 100;
      return {
        id: initialData.id,
        status: 'COMPLETED',
        output: initialData.output,
        executionTimeSec: duration,
      };
    }

    const jobId = initialData.id;
    this.logger.log(`Job ${jobId} queued (status: ${initialData.status}). Polling...`);

    const statusUrl = `https://api.runpod.ai/v2/${cleanEndpoint}/status/${jobId}`;

    while (Date.now() - startTime < timeout) {
      const remainingMs = timeout - (Date.now() - startTime);
      await new Promise((resolve) => setTimeout(resolve, Math.min(pollInterval, remainingMs)));

      const pollTimeout = Math.max(1, timeout - (Date.now() - startTime));
      const pollRes = await this.fetchWithTimeout(
        statusUrl,
        {
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
        },
        pollTimeout,
      );

      if (!pollRes.ok) {
        const errText = await pollRes.text().catch(() => 'Unknown network error');
        throw new BadGatewayException(`RunPod status error (${pollRes.status}): ${errText}`);
      }

      const pollData = (await pollRes.json()) as { status: string; output?: TOutput; error?: string };

      if (pollData.status === 'COMPLETED') {
        const duration = Math.round(((Date.now() - startTime) / 1000) * 100) / 100;
        return {
          id: jobId,
          status: 'COMPLETED',
          output: pollData.output,
          executionTimeSec: duration,
        };
      }

      if (pollData.status === 'FAILED') {
        throw new BadGatewayException(`RunPod job ${jobId} failed: ${pollData.error || 'Unknown worker error'}`);
      }
    }

    throw new GatewayTimeoutException(`RunPod job ${jobId} timed out after ${timeout / 1000}s`);
  }

  private async fetchWithTimeout(
    url: string,
    init: RequestInit,
    timeoutMs: number,
  ): Promise<Response> {
    try {
      return await fetch(url, {
        ...init,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err: unknown) {
      if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
        throw new GatewayTimeoutException(`RunPod request timed out after ${timeoutMs}ms`);
      }
      const message = err instanceof Error ? err.message : 'Unknown network error';
      throw new BadGatewayException(`RunPod network error: ${message}`);
    }
  }
}
