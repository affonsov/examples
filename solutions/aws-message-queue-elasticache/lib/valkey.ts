import {
  GlideClient,
  GlideClusterClient,
  ServiceType,
  type AwsCredentials,
  type BaseClient,
  type GlideClientConfiguration,
  type GlideClusterClientConfiguration,
} from '@valkey/valkey-glide'
import { awsCredentialsProvider } from '@vercel/oidc-aws-credentials-provider'

/**
 * Two connection modes, picked from the environment:
 *
 * - `aws`: Amazon ElastiCache Serverless over its public endpoint. TLS is on and
 *   the client signs IAM auth tokens with credentials obtained through Vercel OIDC
 *   federation (no password is stored). Selected when `ELASTICACHE_ENDPOINT` is set.
 * - `local`: a plain Valkey server, for example
 *   `docker run -p 127.0.0.1:6379:6379 valkey/valkey`.
 *   Uses `VALKEY_ENDPOINT` (`host:port`), defaulting to `localhost:6379`.
 */
export type ValkeyConnectionConfig =
  | {
      mode: 'aws'
      host: string
      port: number
      region: string
      roleArn: string
      cacheName: string
      user: string
    }
  | { mode: 'local'; host: string; port: number }

type Env = Record<string, string | undefined>

const AWS_REQUIRED_VARS = [
  'AWS_ROLE_ARN',
  'AWS_REGION',
  'ELASTICACHE_CACHE_NAME',
  'ELASTICACHE_USER',
] as const

// Cache settings that only make sense together with ELASTICACHE_ENDPOINT.
const ELASTICACHE_VARS = [
  'ELASTICACHE_PORT',
  'ELASTICACHE_CACHE_NAME',
  'ELASTICACHE_USER',
] as const

export function resolveConnectionConfig(
  env: Env = process.env
): ValkeyConnectionConfig {
  if (env.ELASTICACHE_ENDPOINT) {
    const missing = AWS_REQUIRED_VARS.filter((name) => !env[name])
    if (missing.length > 0) {
      throw new Error(
        `ELASTICACHE_ENDPOINT is set but these variables are missing: ${missing.join(', ')}`
      )
    }
    return {
      mode: 'aws',
      host: env.ELASTICACHE_ENDPOINT,
      port: parsePort(env.ELASTICACHE_PORT || '6379', 'ELASTICACHE_PORT'),
      region: env.AWS_REGION!,
      roleArn: env.AWS_ROLE_ARN!,
      cacheName: env.ELASTICACHE_CACHE_NAME!,
      user: env.ELASTICACHE_USER!,
    }
  }

  // Fail fast instead of silently falling back to localhost when the cache is
  // half configured, or when a Vercel deployment has no cache configured at all.
  const partial = ELASTICACHE_VARS.filter((name) => env[name])
  if (partial.length > 0) {
    throw new Error(
      `${partial.join(', ')} is set but ELASTICACHE_ENDPOINT is missing`
    )
  }
  if (
    !env.VALKEY_ENDPOINT &&
    (env.VERCEL_ENV === 'production' || env.VERCEL_ENV === 'preview')
  ) {
    throw new Error(
      'ELASTICACHE_ENDPOINT is missing: set the ELASTICACHE_* environment variables for this deployment'
    )
  }

  const [host, portStr] = (env.VALKEY_ENDPOINT || 'localhost:6379').split(':')
  if (!host || !portStr) {
    throw new Error('VALKEY_ENDPOINT must be in format host:port')
  }
  return { mode: 'local', host, port: parsePort(portStr, 'VALKEY_ENDPOINT') }
}

function parsePort(value: string, name: string): number {
  const port = parseInt(value, 10)
  if (isNaN(port)) {
    throw new Error(`${name} must contain a numeric port`)
  }
  return port
}

/**
 * Adapts the Vercel OIDC credentials provider (AWS SDK shape) to the shape
 * GLIDE expects for signing IAM auth tokens.
 */
function createGlideCredentialProvider(roleArn: string, region: string) {
  const provider = awsCredentialsProvider({
    roleArn,
    clientConfig: { region },
  })
  return async (): Promise<AwsCredentials> => {
    const credentials = await provider()
    return {
      accessKeyId: credentials.accessKeyId,
      secretAccessKey: credentials.secretAccessKey,
      sessionToken: credentials.sessionToken,
      expiresAtEpochMillis: credentials.expiration?.getTime(),
    }
  }
}

const CLIENT_NAME = 'vercel_message_queue_client'

/**
 * Creates the client for the mode the environment selects. Both client classes
 * extend `BaseClient`, which carries every command this app uses.
 */
export async function createValkeyClient(
  env: Env = process.env
): Promise<BaseClient> {
  const config = resolveConnectionConfig(env)

  if (config.mode === 'local') {
    const localConfig: GlideClientConfiguration = {
      addresses: [{ host: config.host, port: config.port }],
      requestTimeout: 5000,
      clientName: CLIENT_NAME,
    }
    return GlideClient.createClient(localConfig)
  }

  // On Vercel, credentials come from Vercel OIDC federation. Anywhere else (a
  // developer machine, an EC2 instance) there is no OIDC token, so GLIDE falls
  // back to the default AWS credential chain (environment, profile, instance role).
  const onVercel = Boolean(env.VERCEL || env.VERCEL_OIDC_TOKEN)

  // ElastiCache Serverless is cluster-mode enabled, so it needs the cluster client.
  const awsConfig: GlideClusterClientConfiguration = {
    addresses: [{ host: config.host, port: config.port }],
    useTLS: true,
    requestTimeout: 5000,
    clientName: CLIENT_NAME,
    credentials: {
      username: config.user,
      iamConfig: {
        clusterName: config.cacheName,
        service: ServiceType.Elasticache,
        region: config.region,
        ...(onVercel && {
          credentialProvider: createGlideCredentialProvider(
            config.roleArn,
            config.region
          ),
        }),
      },
    },
  }
  return GlideClusterClient.createClient(awsConfig)
}
