import type { VercelConfig } from '@vercel/config/v1'

export const config: VercelConfig = {
  buildCommand: 'pnpm turbo build',
  ignoreCommand: 'pnpm dlx turbo-ignore',
}
