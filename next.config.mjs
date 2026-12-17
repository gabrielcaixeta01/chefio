const supabaseHost = process.env.NEXT_PUBLIC_SUPABASE_URL
  ? new URL(process.env.NEXT_PUBLIC_SUPABASE_URL).host
  : '*.supabase.co'

// CSP em Report-Only: o player (iframe do Bunny), o upload TUS e o Stripe não
// foram exercitados num navegador ao montar esta lista. Rode o fluxo completo,
// confira o console por "Content-Security-Policy-Report-Only" e só então troque
// a chave para 'Content-Security-Policy'.
const csp = [
  "default-src 'self'",
  // Next injeta scripts inline; sem nonce não há como tirar o 'unsafe-inline'.
  "script-src 'self' 'unsafe-inline' https://va.vercel-scripts.com https://js.stripe.com",
  "style-src 'self' 'unsafe-inline'",
  `img-src 'self' data: blob: https://${supabaseHost} https://images.unsplash.com https://*.b-cdn.net`,
  "font-src 'self' data:",
  `connect-src 'self' https://${supabaseHost} wss://${supabaseHost} https://video.bunnycdn.com https://vitals.vercel-insights.com https://api.stripe.com`,
  "frame-src https://iframe.mediadelivery.net https://js.stripe.com https://checkout.stripe.com",
  "media-src 'self' blob: https://*.b-cdn.net",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self' https://checkout.stripe.com",
  "frame-ancestors 'none'",
].join('; ')

const securityHeaders = [
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
  { key: 'Content-Security-Policy-Report-Only', value: csp },
]

/** @type {import('next').NextConfig} */
const nextConfig = {
  async headers() {
    return [{ source: '/:path*', headers: securityHeaders }]
  },
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: '*.supabase.co',
        pathname: '/storage/v1/object/**',
      },
      {
        protocol: 'https',
        hostname: 'images.unsplash.com',
      },
      {
        protocol: 'https',
        hostname: 'vz-*.b-cdn.net',
      },
    ],
  },
}

export default nextConfig
