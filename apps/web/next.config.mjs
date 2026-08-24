/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // §14.10 asks that pointing the front end at the phase-two Java service be a change to
  // exactly one variable, and names it API_BASE_URL. A value the browser reads has to be
  // inlined at build time under a NEXT_PUBLIC_ name, so the two are reconciled here rather
  // than in the client: set either, read one. API_BASE_URL wins when both are set, because
  // it is the name the contract uses. Being a build-time inline, it is baked by
  // `npm run build` — changing it means rebuilding, not restarting (pending §4.4).
  env: {
    NEXT_PUBLIC_API_BASE_URL:
      process.env.API_BASE_URL ?? process.env.NEXT_PUBLIC_API_BASE_URL ?? '/api/v1',
  },
  // The workspace packages ship TypeScript source, so Next compiles them itself.
  transpilePackages: ['@ttms/core', '@ttms/shared'],
  experimental: {
    // The workbook layer needs the filesystem and a long-lived process.
    serverComponentsExternalPackages: ['xlsx', 'bcryptjs'],
  },
  eslint: { ignoreDuringBuilds: true },
  logging: { fetches: { fullUrl: false } },
  webpack: (config) => {
    // The workspace packages are ESM-correct TypeScript: they import './rank.js', which
    // on disk is rank.ts. Teach webpack the same mapping tsc and tsx already use.
    config.resolve.extensionAlias = {
      ...config.resolve.extensionAlias,
      '.js': ['.ts', '.tsx', '.js'],
    };
    return config;
  },
};

export default nextConfig;
