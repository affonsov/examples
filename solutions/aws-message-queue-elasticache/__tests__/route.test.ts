import { describe, it, expect, vi, beforeEach } from 'vitest'

const mockClient = {
  xadd: vi.fn(),
  xautoclaim: vi.fn(),
  xreadgroup: vi.fn(),
  xack: vi.fn(),
  xgroupCreate: vi.fn().mockResolvedValue('OK'),
}

vi.mock('@valkey/valkey-glide', () => ({
  ClosingError: class ClosingError extends Error {},
  GlideClient: {
    createClient: vi.fn().mockResolvedValue(mockClient),
  },
  GlideClusterClient: {
    createClient: vi.fn().mockResolvedValue(mockClient),
  },
  ServiceType: { Elasticache: 'Elasticache', MemoryDB: 'MemoryDB' },
}))

vi.mock('@vercel/oidc-aws-credentials-provider', () => ({
  awsCredentialsProvider: vi.fn(() => vi.fn()),
}))

process.env.VALKEY_ENDPOINT = 'localhost:6379'

const { POST, GET, DELETE } = await import('../app/api/messages/route')

beforeEach(() => {
  mockClient.xadd.mockReset()
  mockClient.xautoclaim.mockReset()
  mockClient.xreadgroup.mockReset()
  mockClient.xack.mockReset()
  mockClient.xgroupCreate.mockResolvedValue('OK')
})

describe('Valkey client config', () => {
  it('connects with a named client for observability', async () => {
    mockClient.xautoclaim.mockResolvedValue(['0-0', {}, []])
    mockClient.xreadgroup.mockResolvedValue([])
    await GET()

    const { GlideClient } = await import('@valkey/valkey-glide')
    expect(GlideClient.createClient).toHaveBeenCalledWith(
      expect.objectContaining({ clientName: 'vercel_message_queue_client' })
    )
  })
})

describe('POST /api/messages', () => {
  it('returns 201 with streamMessageId on valid input', async () => {
    mockClient.xadd.mockResolvedValue('1234567890-0')

    const request = new Request('http://localhost/api/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Alice',
        email: 'alice@test.com',
        message: 'Hello',
      }),
    })

    const response = await POST(request)
    const data = await response.json()

    expect(response.status).toBe(201)
    expect(data.streamMessageId).toBe('1234567890-0')
    expect(data.timestamp).toBeDefined()
  })

  it('returns 400 on missing fields', async () => {
    const request = new Request('http://localhost/api/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Alice' }),
    })

    const response = await POST(request)
    expect(response.status).toBe(400)
  })

  it('returns 400 on oversized name', async () => {
    const request = new Request('http://localhost/api/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'x'.repeat(201),
        email: 'a@b.com',
        message: 'hi',
      }),
    })

    const response = await POST(request)
    const data = await response.json()

    expect(response.status).toBe(400)
    expect(data.error).toContain('200')
  })

  it('sends the contact form to the stream with a capped length', async () => {
    mockClient.xadd.mockResolvedValue('1-0')

    const request = new Request('http://localhost/api/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'A', email: 'a@b.com', message: 'hi' }),
    })
    await POST(request)

    expect(mockClient.xadd).toHaveBeenCalledWith(
      'contact-messages',
      [
        ['name', 'A'],
        ['email', 'a@b.com'],
        ['message', 'hi'],
        ['timestamp', expect.any(String)],
      ],
      { trim: { method: 'maxlen', threshold: 10000, exact: false } }
    )
  })

  it('returns 500 without leaking error details', async () => {
    mockClient.xadd.mockRejectedValue(
      new Error('Unexpected failure at secret-host.internal:6379')
    )

    const request = new Request('http://localhost/api/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'A', email: 'a@b.com', message: 'hi' }),
    })

    const response = await POST(request)
    const data = await response.json()

    expect(response.status).toBe(500)
    expect(data.error).toBe('Failed to produce message')
    expect(data.error).not.toContain('secret-host')
  })

  it.each([
    ['a refused connection', 'Connection refused to secret-host.internal:6379'],
    ['a missing Vercel OIDC token', "VercelOidcTokenError: The 'x-vercel-oidc-token' header is missing"],
    ['a failed client creation', 'Failed to create client: IAM authentication error: secret-role'],
    ['an STS rejection', 'Failed to get AWS credentials: AccessDenied for secret-role'],
    ['a TLS failure', 'TLS handshake failed for secret-host.internal'],
    ['a Valkey auth rejection', 'WRONGPASS invalid username-password pair for secret-user'],
    ['missing AWS variables', 'ELASTICACHE_ENDPOINT is set but these variables are missing: AWS_ROLE_ARN'],
  ])('returns 503 without leaking details for %s', async (_label, detail) => {
    mockClient.xadd.mockRejectedValue(new Error(detail))

    const request = new Request('http://localhost/api/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'A', email: 'a@b.com', message: 'hi' }),
    })

    const response = await POST(request)
    const data = await response.json()

    expect(response.status).toBe(503)
    expect(data.error).toContain('Unable to connect to the Valkey server')
    expect(JSON.stringify(data)).not.toMatch(/secret/)
  })
})

describe('GET /api/messages', () => {
  it('returns claimed message from xautoclaim', async () => {
    mockClient.xautoclaim.mockResolvedValue([
      '0-0',
      {
        '111-0': [
          ['name', 'Bob'],
          ['email', 'bob@test.com'],
          ['message', 'Hi'],
          ['timestamp', '2024-01-01T00:00:00Z'],
        ],
      },
      [],
    ])

    const response = await GET()
    const data = await response.json()

    expect(response.status).toBe(200)
    expect(data.message.name).toBe('Bob')
    expect(data.message.claimed).toBe(true)
    expect(data.message.streamMessageId).toBe('111-0')
  })

  it('falls back to xreadgroup when no claimed messages', async () => {
    mockClient.xautoclaim.mockResolvedValue(['0-0', {}, []])
    mockClient.xreadgroup.mockResolvedValue([
      {
        key: 'contact-messages',
        value: {
          '222-0': [
            ['name', 'Carol'],
            ['email', 'c@t.com'],
            ['message', 'Hey'],
            ['timestamp', '2024-01-01'],
          ],
        },
      },
    ])

    const response = await GET()
    const data = await response.json()

    expect(response.status).toBe(200)
    expect(data.message.name).toBe('Carol')
    expect(data.message.claimed).toBeUndefined()
  })

  it('returns null when queue is empty', async () => {
    mockClient.xautoclaim.mockResolvedValue(['0-0', {}, []])
    mockClient.xreadgroup.mockResolvedValue([])

    const response = await GET()
    const data = await response.json()

    expect(response.status).toBe(200)
    expect(data.message).toBeNull()
  })
})

describe('DELETE /api/messages', () => {
  it('acknowledges message successfully', async () => {
    mockClient.xack.mockResolvedValue(1)

    const request = new Request(
      'http://localhost/api/messages?messageId=111-0',
      {
        method: 'DELETE',
      }
    )

    const response = await DELETE(request)
    const data = await response.json()

    expect(response.status).toBe(200)
    expect(data.success).toBe(true)
    expect(mockClient.xack).toHaveBeenCalledWith(
      'contact-messages',
      'contact-processors',
      ['111-0']
    )
  })

  it('returns 400 when messageId is missing', async () => {
    const request = new Request('http://localhost/api/messages', {
      method: 'DELETE',
    })

    const response = await DELETE(request)
    expect(response.status).toBe(400)
  })
})

describe('client lifecycle', () => {
  const emptyQueue = () => {
    mockClient.xautoclaim.mockResolvedValue(['0-0', {}, []])
    mockClient.xreadgroup.mockResolvedValue([])
  }

  async function freshRoute() {
    vi.resetModules()
    const glide = await import('@valkey/valkey-glide')
    vi.mocked(glide.GlideClient.createClient).mockClear()
    vi.mocked(glide.GlideClusterClient.createClient).mockClear()
    const route = await import('../app/api/messages/route')
    return { route, glide }
  }

  it('creates one client for concurrent first requests', async () => {
    emptyQueue()
    const { route, glide } = await freshRoute()

    await Promise.all([route.GET(), route.GET(), route.GET()])

    expect(glide.GlideClient.createClient).toHaveBeenCalledTimes(1)
  })

  it('reuses the same client for later requests', async () => {
    emptyQueue()
    const { route, glide } = await freshRoute()

    const first = await route.GET()
    const second = await route.GET()

    expect(first.status).toBe(200)
    expect(second.status).toBe(200)
    expect(glide.GlideClient.createClient).toHaveBeenCalledTimes(1)
  })

  it('retries client creation after a failure', async () => {
    emptyQueue()
    const { route, glide } = await freshRoute()
    vi.mocked(glide.GlideClient.createClient).mockRejectedValueOnce(
      new Error('Failed to create client')
    )

    const failed = await route.GET()
    const retried = await route.GET()

    expect(failed.status).toBe(503)
    expect(retried.status).toBe(200)
    expect(glide.GlideClient.createClient).toHaveBeenCalledTimes(2)
  })

  it('creates a new client after the old one closed for good', async () => {
    emptyQueue()
    const { route, glide } = await freshRoute()
    await route.GET()
    mockClient.xgroupCreate.mockClear()
    mockClient.xautoclaim.mockRejectedValueOnce(
      new glide.ClosingError('client closed')
    )

    const failed = await route.GET()
    const recovered = await route.GET()

    expect(failed.status).toBe(500)
    expect(recovered.status).toBe(200)
    expect(glide.GlideClient.createClient).toHaveBeenCalledTimes(2)
    expect(mockClient.xgroupCreate).toHaveBeenCalledTimes(1)
  })

  it('keeps the client after an ordinary command error', async () => {
    emptyQueue()
    const { route, glide } = await freshRoute()
    await route.GET()
    mockClient.xautoclaim.mockRejectedValueOnce(new Error('WRONGTYPE'))

    await route.GET()
    await route.GET()

    expect(glide.GlideClient.createClient).toHaveBeenCalledTimes(1)
  })

  it('creates the consumer group once', async () => {
    emptyQueue()
    const { route } = await freshRoute()
    mockClient.xgroupCreate.mockClear()

    await route.GET()
    await route.GET()

    expect(mockClient.xgroupCreate).toHaveBeenCalledTimes(1)
    expect(mockClient.xgroupCreate).toHaveBeenCalledWith(
      'contact-messages',
      'contact-processors',
      '0',
      { mkStream: true }
    )
  })

  it('uses the cluster client when ELASTICACHE_ENDPOINT is set', async () => {
    emptyQueue()
    const env = {
      ELASTICACHE_ENDPOINT: 'my-cache.serverless.use1.cache.amazonaws.com',
      ELASTICACHE_CACHE_NAME: 'my-cache',
      ELASTICACHE_USER: 'default.iam-user',
      AWS_REGION: 'us-east-1',
      AWS_ROLE_ARN: 'arn:aws:iam::123456789012:role/vercel-app',
    }
    Object.assign(process.env, env)
    try {
      const { route, glide } = await freshRoute()
      await route.GET()

      expect(glide.GlideClusterClient.createClient).toHaveBeenCalledTimes(1)
      expect(glide.GlideClient.createClient).not.toHaveBeenCalled()
    } finally {
      for (const name of Object.keys(env)) delete process.env[name]
    }
  })

  it.each([
    ['half configured', { ELASTICACHE_CACHE_NAME: 'my-cache' }],
    ['a deployment without a cache', { VERCEL_ENV: 'production' }],
  ])('returns 503 for %s', async (_case, env) => {
    const saved = process.env.VALKEY_ENDPOINT
    delete process.env.VALKEY_ENDPOINT
    Object.assign(process.env, env)
    try {
      const { route, glide } = await freshRoute()
      const response = await route.GET()

      expect(response.status).toBe(503)
      expect(glide.GlideClient.createClient).not.toHaveBeenCalled()
    } finally {
      for (const name of Object.keys(env)) delete process.env[name]
      process.env.VALKEY_ENDPOINT = saved
    }
  })
})
