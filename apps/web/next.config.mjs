/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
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
