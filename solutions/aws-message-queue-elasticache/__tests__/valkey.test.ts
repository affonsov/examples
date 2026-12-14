import { describe, it, expect, vi, beforeEach } from 'vitest'

const credentialProvider = vi.fn()

vi.mock('@valkey/valkey-glide', () => ({
  GlideClient: { createClient: vi.fn().mockResolvedValue({ kind: 'standalone' }) },
  GlideClusterClient: {
    createClient: vi.fn().mockResolvedValue({ kind: 'cluster' }),
  },
  ServiceType: { Elasticache: 'Elasticache', MemoryDB: 'MemoryDB' },
}))

vi.mock('@vercel/oidc-aws-credentials-provider', () => ({
  awsCredentialsProvider: vi.fn(() => credentialProvider),
}))

const { resolveConnectionConfig, createValkeyClient } = await import(
  '../lib/valkey'
)
const glide = await import('@valkey/valkey-glide')
const oidc = await import('@vercel/oidc-aws-credentials-provider')

const awsEnv = {
  ELASTICACHE_ENDPOINT: 'my-cache.serverless.use1.cache.amazonaws.com',
  ELASTICACHE_PORT: '6379',
  ELASTICACHE_CACHE_NAME: 'my-cache',
  ELASTICACHE_USER: 'default',
  AWS_REGION: 'us-east-1',
  AWS_ROLE_ARN: 'arn:aws:iam::123456789012:role/vercel-app',
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('resolveConnectionConfig', () => {
  it('uses local mode with the default endpoint when nothing is set', () => {
    expect(resolveConnectionConfig({})).toEqual({
      mode: 'local',
      host: 'localhost',
      port: 6379,
    })
  })

  it('reads VALKEY_ENDPOINT in local mode', () => {
    expect(resolveConnectionConfig({ VALKEY_ENDPOINT: 'valkey:7000' })).toEqual({
      mode: 'local',
      host: 'valkey',
      port: 7000,
    })
  })

  it('rejects a VALKEY_ENDPOINT without a port', () => {
    expect(() => resolveConnectionConfig({ VALKEY_ENDPOINT: 'valkey' })).toThrow(
      'host:port'
    )
  })

  it('uses aws mode when ELASTICACHE_ENDPOINT is set', () => {
    expect(resolveConnectionConfig(awsEnv)).toEqual({
      mode: 'aws',
      host: awsEnv.ELASTICACHE_ENDPOINT,
      port: 6379,
      region: 'us-east-1',
      roleArn: awsEnv.AWS_ROLE_ARN,
      cacheName: 'my-cache',
      user: 'default',
    })
  })

  it('defaults the port to 6379 in aws mode', () => {
    const { ELASTICACHE_PORT: _port, ...env } = awsEnv
    expect(resolveConnectionConfig(env)).toMatchObject({ port: 6379 })
  })

  it('lists every missing variable in aws mode', () => {
    expect(() =>
      resolveConnectionConfig({ ELASTICACHE_ENDPOINT: 'host' })
    ).toThrow(
      'AWS_ROLE_ARN, AWS_REGION, ELASTICACHE_CACHE_NAME, ELASTICACHE_USER'
    )
  })
})

describe('resolveConnectionConfig input checks', () => {
  it('rejects a non-numeric ELASTICACHE_PORT', () => {
    expect(() =>
      resolveConnectionConfig({ ...awsEnv, ELASTICACHE_PORT: 'abc' })
    ).toThrow('numeric port')
  })

  it('rejects a non-numeric port in VALKEY_ENDPOINT', () => {
    expect(() =>
      resolveConnectionConfig({ VALKEY_ENDPOINT: 'valkey:abc' })
    ).toThrow('numeric port')
  })

  it('rejects ELASTICACHE_* settings without ELASTICACHE_ENDPOINT', () => {
    const { ELASTICACHE_ENDPOINT: _endpoint, ...env } = awsEnv
    expect(() => resolveConnectionConfig(env)).toThrow(
      'ELASTICACHE_PORT, ELASTICACHE_CACHE_NAME, ELASTICACHE_USER is set but ELASTICACHE_ENDPOINT is missing'
    )
  })

  it.each(['production', 'preview'])(
    'rejects a %s deployment with no endpoint',
    (vercelEnv) => {
      expect(() =>
        resolveConnectionConfig({ VERCEL: '1', VERCEL_ENV: vercelEnv })
      ).toThrow('ELASTICACHE_ENDPOINT is missing')
    }
  )

  it('allows local Valkey after vercel env pull (development)', () => {
    expect(
      resolveConnectionConfig({ VERCEL: '1', VERCEL_ENV: 'development' })
    ).toMatchObject({ mode: 'local', host: 'localhost' })
  })

  it('allows VALKEY_ENDPOINT on a Vercel deployment', () => {
    expect(
      resolveConnectionConfig({
        VERCEL_ENV: 'preview',
        VALKEY_ENDPOINT: 'valkey:6379',
      })
    ).toMatchObject({ mode: 'local', host: 'valkey' })
  })

  it('treats a blank ELASTICACHE_ENDPOINT as unset', () => {
    expect(resolveConnectionConfig({ ELASTICACHE_ENDPOINT: '' })).toMatchObject({
      mode: 'local',
    })
  })
})

const vercelEnv = { ...awsEnv, VERCEL: '1' }

describe('createValkeyClient', () => {
  it('creates a plain standalone client in local mode', async () => {
    await createValkeyClient({})
    expect(glide.GlideClient.createClient).toHaveBeenCalledWith(
      expect.objectContaining({
        addresses: [{ host: 'localhost', port: 6379 }],
        clientName: 'vercel_message_queue_client',
      })
    )
    expect(glide.GlideClusterClient.createClient).not.toHaveBeenCalled()
  })

  it('creates a TLS cluster client with IAM auth in aws mode', async () => {
    await createValkeyClient(vercelEnv)
    expect(glide.GlideClient.createClient).not.toHaveBeenCalled()
    expect(glide.GlideClusterClient.createClient).toHaveBeenCalledWith(
      expect.objectContaining({
        addresses: [{ host: awsEnv.ELASTICACHE_ENDPOINT, port: 6379 }],
        useTLS: true,
        credentials: {
          username: 'default',
          iamConfig: expect.objectContaining({
            clusterName: 'my-cache',
            service: 'Elasticache',
            region: 'us-east-1',
            credentialProvider: expect.any(Function),
          }),
        },
      })
    )
  })

  it('assumes the app role through Vercel OIDC', async () => {
    await createValkeyClient(vercelEnv)
    expect(oidc.awsCredentialsProvider).toHaveBeenCalledWith({
      roleArn: awsEnv.AWS_ROLE_ARN,
      clientConfig: { region: 'us-east-1' },
    })
  })

  it('converts SDK credentials to the GLIDE credential shape', async () => {
    const expiration = new Date('2030-01-01T00:00:00Z')
    credentialProvider.mockResolvedValue({
      accessKeyId: 'AKIA',
      secretAccessKey: 'secret',
      sessionToken: 'token',
      expiration,
    })
    await createValkeyClient(vercelEnv)

    const [config] = vi.mocked(glide.GlideClusterClient.createClient).mock
      .calls[0] as [any]
    const provider = config.credentials.iamConfig.credentialProvider
    await expect(provider()).resolves.toEqual({
      accessKeyId: 'AKIA',
      secretAccessKey: 'secret',
      sessionToken: 'token',
      expiresAtEpochMillis: expiration.getTime(),
    })
  })

  it('uses the default AWS credential chain outside Vercel', async () => {
    await createValkeyClient(awsEnv)

    const [config] = vi.mocked(glide.GlideClusterClient.createClient).mock
      .calls[0] as [any]
    expect(config.credentials.iamConfig).not.toHaveProperty('credentialProvider')
    expect(oidc.awsCredentialsProvider).not.toHaveBeenCalled()
  })

  it('treats a pulled VERCEL_OIDC_TOKEN as running with Vercel OIDC', async () => {
    await createValkeyClient({ ...awsEnv, VERCEL_OIDC_TOKEN: 'token' })

    const [config] = vi.mocked(glide.GlideClusterClient.createClient).mock
      .calls[0] as [any]
    expect(config.credentials.iamConfig.credentialProvider).toEqual(
      expect.any(Function)
    )
  })
})
