import path from 'node:path';
import type { NextConfig } from 'next';

// Local development reads the repository .env; containers receive environment at runtime.
try {
  process.loadEnvFile(path.resolve(process.cwd(), '../../.env'));
} catch {
  /* no root .env: rely on the environment */
}

const config: NextConfig = {
  output: 'standalone',
  outputFileTracingRoot: path.resolve(process.cwd(), '../..'),
  transpilePackages: ['@kin/contracts', '@kin/domain', '@kin/fixtures', '@kin/intent', '@kin/providers', '@kin/service', '@kin/db', '@kin/voice'],
  // The Piper TTS addon needs its sibling shared libraries (onnxruntime, sherpa-onnx C API) at runtime.
  outputFileTracingIncludes: {
    '/api/v1/audio/speak': ['../../node_modules/.pnpm/sherpa-onnx-linux-*/node_modules/sherpa-onnx-linux-*/**/*', '../../node_modules/.pnpm/sherpa-onnx-node@*/node_modules/sherpa-onnx-node/**/*'],
  },
  serverExternalPackages: ['sherpa-onnx-node', 'pg', 'pino', 'better-auth', 'embedded-postgres'],
  poweredByHeader: false,
  async rewrites() {
    // The public product page is a static file built with the design kit.
    return { beforeFiles: [{ source: '/', destination: '/index.html' }], afterFiles: [], fallback: [] };
  },
  async headers() {
    return [
      { source: '/api/:path*', headers: [{ key: 'Cache-Control', value: 'no-store' }] },
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'same-origin' },
          { key: 'Permissions-Policy', value: 'microphone=(self), camera=(), geolocation=()' },
        ],
      },
    ];
  },
};
export default config;
