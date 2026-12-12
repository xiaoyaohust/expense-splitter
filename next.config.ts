import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  serverExternalPackages: ['better-sqlite3'],
  turbopack: { root: __dirname },
  outputFileTracingRoot: __dirname,
  outputFileTracingExcludes: {
    '/*': ['./backups/**/*', './expenses.db*', './tests/**/*'],
  },
};

export default nextConfig;
