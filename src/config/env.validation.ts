function isPostgresUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'postgres:' || parsed.protocol === 'postgresql:';
  } catch {
    return false;
  }
}

function isHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function readTrimmed(env: NodeJS.ProcessEnv, key: string): string {
  return env[key]?.trim() ?? '';
}

function validatePostgresEnv(env: NodeJS.ProcessEnv, errors: string[]): void {
  const url = readTrimmed(env, 'DATABASE_URL') || readTrimmed(env, 'PAPIKAPI_POSTGRES_URL');
  if (!url) {
    errors.push('DATABASE_URL (or PAPIKAPI_POSTGRES_URL) is required');
    return;
  }
  if (!isPostgresUrl(url)) {
    errors.push('DATABASE_URL (or PAPIKAPI_POSTGRES_URL) must be a valid postgres:// or postgresql:// URL');
  }
}

function validateRequiredKey(env: NodeJS.ProcessEnv, key: string, errors: string[]): void {
  if (!readTrimmed(env, key)) {
    errors.push(`${key} is required`);
  }
}

function validateOptionalUrl(env: NodeJS.ProcessEnv, key: string, errors: string[]): void {
  const value = readTrimmed(env, key);
  if (!value) {
    return;
  }
  if (!isHttpUrl(value)) {
    errors.push(`${key} must be a valid http:// or https:// URL`);
  }
}

function validateCorsOrigin(env: NodeJS.ProcessEnv, errors: string[]): void {
  const raw = readTrimmed(env, 'PAPIKAPI_CORS_ORIGIN');
  if (!raw || raw === '*') {
    return;
  }
  const origins = raw.split(',').map((entry) => entry.trim()).filter((entry) => entry.length > 0);
  if (origins.some((origin) => !isHttpUrl(origin))) {
    errors.push('PAPIKAPI_CORS_ORIGIN must contain valid http:// or https:// URLs');
  }
}

export function validateEnv(env: NodeJS.ProcessEnv = process.env): void {
  const errors: string[] = [];

  validatePostgresEnv(env, errors);

  const googleClientIds = readTrimmed(env, 'GOOGLE_CLIENT_IDS') || readTrimmed(env, 'GOOGLE_CLIENT_ID');
  if (!googleClientIds) {
    errors.push('GOOGLE_CLIENT_IDS (or GOOGLE_CLIENT_ID) is required');
  }

  validateRequiredKey(env, 'RUNPOD_API_KEY', errors);
  validateRequiredKey(env, 'RUNPOD_FLUX_ENDPOINT_ID', errors);
  validateRequiredKey(env, 'RUNPOD_TRELLIS_ENDPOINT_ID', errors);
  validateOptionalUrl(env, 'RUNPOD_API_URL', errors);
  validateCorsOrigin(env, errors);

  if (errors.length > 0) {
    throw new Error(`Invalid environment configuration: ${errors.join('; ')}`);
  }
}
