import { plainToInstance } from 'class-transformer';
import {
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUrl,
  Max,
  Min,
  ValidateIf,
  validateSync,
} from 'class-validator';

/** Ceiling on both Mongo query budgets. These exist to stop one slow query holding a connection
 *  open on a shared host, so an operator typo (500000 for 5000) must not silently disable them.
 *  60s is already far beyond any measured query -- the slowest observed was ~24s. */
const MAX_QUERY_BUDGET_MS = 60_000;

/** Ceiling on both request-rate limits. High enough that no legitimate operator setting is
 *  refused -- the shipped defaults are 1200 and 60 -- but it still catches the typo that would
 *  effectively disable the limiter on a database host shared with other services. */
const MAX_RATE_LIMIT = 100_000;

/**
 * Every env var this app reads, validated once at boot. Fails fast with the offending variable
 * named, rather than a NestJS app that starts fine and only breaks on the first request that
 * touches the misconfigured value -- see @nestjs/config's `validate` hook in configuration.ts.
 */
class EnvironmentVariables {
  @IsString()
  @IsNotEmpty()
  MONGODB_URI!: string;

  @IsString()
  @IsNotEmpty()
  MONGODB_DB!: string;

  @IsString()
  @IsNotEmpty()
  MONGODB_COLLECTION!: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(65535)
  PORT?: number;

  // Deliberately not @IsUrl-strict about localhost -- IsUrl rejects bare "http://localhost:4200"
  // without require_tld: false, and dev needs exactly that value (see .env.example).
  @IsOptional()
  @IsUrl({ require_tld: false })
  FRONTEND_URL?: string;

  // The origin the published metadata names (JSON-LD ids, sitemaps, the OAI-PMH baseURL). Defaults
  // to the production site, so only a staging or test deployment needs to set it.
  @IsOptional()
  @IsUrl({ require_tld: false })
  PUBLIC_ORIGIN?: string;

  @IsOptional()
  @IsInt()
  @Min(100)
  @Max(MAX_QUERY_BUDGET_MS)
  MONGO_MAX_TIME_MS?: number;

  @IsOptional()
  @IsInt()
  @Min(100)
  @Max(MAX_QUERY_BUDGET_MS)
  MONGO_SEARCH_MAX_TIME_MS?: number;

  @IsOptional()
  @IsInt()
  @Min(100)
  @Max(MAX_QUERY_BUDGET_MS)
  MONGO_EXPORT_MAX_TIME_MS?: number;

  // Reverse proxies in front of this process: 1 behind the UI's nginx alone (local stack), 2 when
  // the host's own proxy also sits in front (production). 0 is allowed for a bare process.
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(5)
  TRUST_PROXY_HOPS?: number;

  // Requests in progress before the API sheds load with a 503. See common/load-shed.ts.
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10_000)
  MAX_IN_FLIGHT?: number;

  // Both rate limits are per minute per client IP. @Min(1) rather than @Min(0): zero would mean
  // "refuse every request", which is never what an operator means to type, and is indistinguishable
  // from the service being down.
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_RATE_LIMIT)
  RATE_LIMIT_PER_MINUTE?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_RATE_LIMIT)
  EXPORT_RATE_LIMIT_PER_MINUTE?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_RATE_LIMIT)
  OAI_RATE_LIMIT_PER_MINUTE?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_RATE_LIMIT)
  MCP_RATE_LIMIT_PER_MINUTE?: number;

  // All four are optional and all four are inert unless MATOMO_TOKEN is set -- see
  // analytics/matomo.interceptor.ts. MATOMO_TOKEN is the only credential this service has.
  @IsOptional()
  @IsUrl({ require_tld: false })
  MATOMO_URL?: string;

  // Required once MATOMO_TOKEN is set: the tracker's constructor asserts on a site ID, so a token
  // without one would otherwise pass here and crash the process later in boot, as an assertion
  // failure from inside a dependency rather than this file's named error.
  @ValidateIf((o: EnvironmentVariables) => !!o.MATOMO_TOKEN)
  @IsString()
  @IsNotEmpty({ message: 'MATOMO_SITE_ID must be set when MATOMO_TOKEN is set' })
  MATOMO_SITE_ID?: string;

  @IsOptional()
  @IsString()
  MATOMO_TOKEN?: string;

  @IsOptional()
  @IsUrl({ require_tld: false })
  MATOMO_PUBLIC_ORIGIN?: string;
}

export function validate(config: Record<string, unknown>): EnvironmentVariables {
  const validated = plainToInstance(EnvironmentVariables, config, {
    enableImplicitConversion: true,
  });
  const errors = validateSync(validated, { skipMissingProperties: false });

  if (errors.length > 0) {
    const messages = errors
      .map((e) => `  ${e.property}: ${Object.values(e.constraints ?? {}).join(', ')}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${messages}`);
  }

  return validated;
}
