import { Injectable } from '@nestjs/common';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

@Injectable()
export class ApiConfigService {
  private readonly _resourcesDir: string;
  private readonly _modelsDir: string;

  constructor() {
    const cwd = process.cwd();

    // Resolve resources directory path
    if (process.env['PAPIKAPI_RESOURCES_DIR']) {
      this._resourcesDir = process.env['PAPIKAPI_RESOURCES_DIR'];
    } else if (existsSync(join(cwd, 'resources'))) {
      this._resourcesDir = join(cwd, 'resources');
    } else if (existsSync(join(cwd, 'apps/papikapi-api/resources'))) {
      this._resourcesDir = join(cwd, 'apps/papikapi-api/resources');
    } else {
      this._resourcesDir = resolve(cwd, 'resources');
    }

    // Resolve models directory path
    if (process.env['PAPIKAPI_MODELS_DIR']) {
      this._modelsDir = process.env['PAPIKAPI_MODELS_DIR'];
    } else if (existsSync(join(cwd, 'public/models'))) {
      this._modelsDir = join(cwd, 'public/models');
    } else if (existsSync(join(cwd, 'apps/papikapi-api/public/models'))) {
      this._modelsDir = join(cwd, 'apps/papikapi-api/public/models');
    } else {
      this._modelsDir = resolve(cwd, 'public/models');
    }
  }

  get resourcesDir(): string {
    return this._resourcesDir;
  }

  get modelsDir(): string {
    return this._modelsDir;
  }

  get databasePath(): string {
    if (process.env['PAPIKAPI_DATABASE_PATH']) {
      return process.env['PAPIKAPI_DATABASE_PATH'];
    }
    return join(this._resourcesDir, 'papikapi.db');
  }

  get postgresUrl(): string | undefined {
    const url =
      process.env['DATABASE_URL']?.trim() ||
      process.env['PAPIKAPI_POSTGRES_URL']?.trim();
    return url && url.length > 0 ? url : undefined;
  }

  get googleClientIds(): readonly string[] {
    const raw =
      process.env['GOOGLE_CLIENT_IDS']?.trim() ||
      process.env['GOOGLE_CLIENT_ID']?.trim() ||
      '';
    return raw
      .split(',')
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);
  }

  get googlePlayServiceAccountJson(): string | undefined {
    const raw = process.env['GOOGLE_PLAY_SERVICE_ACCOUNT_JSON']?.trim();
    return raw && raw.length > 0 ? raw : undefined;
  }

  get googlePlayPackageName(): string | undefined {
    const raw = process.env['GOOGLE_PLAY_PACKAGE_NAME']?.trim();
    return raw && raw.length > 0 ? raw : undefined;
  }

  get googlePlayProductCredits(): Readonly<Record<string, number>> {
    return this.parseProductCredits(process.env['GOOGLE_PLAY_PRODUCT_CREDITS']);
  }

  private parseProductCredits(
    raw: string | undefined,
  ): Readonly<Record<string, number>> {
    const trimmed = raw?.trim();
    if (!trimmed) {
      return {};
    }
    const parsed: unknown = JSON.parse(trimmed);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new Error('GOOGLE_PLAY_PRODUCT_CREDITS must be a JSON object.');
    }
    const result: Record<string, number> = {};
    for (const [key, value] of Object.entries(parsed)) {
      const productId = key.trim();
      if (
        productId.length > 0 &&
        typeof value === 'number' &&
        Number.isInteger(value) &&
        value > 0
      ) {
        result[productId] = value;
      }
    }
    return result;
  }

  modelDir(name: string): string {
    return join(this._modelsDir, this.cleanName(name));
  }

  resourceDir(name: string): string {
    return join(this._resourcesDir, this.cleanName(name));
  }

  cleanName(name: string): string {
    return (name || '')
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9_-]/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '');
  }
}
