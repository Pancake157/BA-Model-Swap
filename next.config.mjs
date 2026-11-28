// Security headers for every response. The app runs entirely in the browser and talks to no other server.
// React's dev mode needs eval() for debugging. Production builds never use it, so it stays blocked there.
const isDev = process.env.NODE_ENV !== 'production';

// Extra hosts your catalog downloads models and icons from (space-separated https origins), e.g.
//   ASSET_HOSTS="https://cdn.jsdelivr.net https://models.example.com"
// Set it in .env.local for development and in your host's environment settings for production.
const assetHosts = (process.env.ASSET_HOSTS ?? '')
  .split(/\s+/)
  .filter((h) => /^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(h))
  .join(' ');

const csp = [
  "default-src 'self'",
  // Next.js injects small inline scripts/styles; React/three use inline styles.
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ''}`,
  "style-src 'self' 'unsafe-inline'",
  `img-src 'self' data: blob: ${assetHosts}`.trim(),
  "media-src 'self' blob:",
  "font-src 'self'",
  // blob: is needed to read model files the user loads from their own computer.
  `connect-src 'self' blob: data: ${assetHosts}`.trim(),
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

const securityHeaders = [
  { key: 'Content-Security-Policy', value: csp },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=()' },
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' },
];

/** @type {import('next').NextConfig} */
const nextConfig = {
  poweredByHeader: false,
  async headers() {
    return [{ source: '/(.*)', headers: securityHeaders }];
  },
};

export default nextConfig;
