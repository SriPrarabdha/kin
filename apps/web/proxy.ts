import { clerkMiddleware, createRouteMatcher } from '@clerk/nextjs/server';
import { NextResponse } from 'next/server';

// Pages that need a signed-in visitor. API routes authenticate inside each handler (401 JSON, not redirects).
const protectedPage = createRouteMatcher(['/shop(.*)', '/family(.*)', '/account(.*)']);
// Operator-only surfaces: only over localhost, never through the public tunnel.
const operatorOnly = createRouteMatcher(['/settings/providers(.*)', '/demo/scenarios(.*)', '/api/v1/operator(.*)', '/callback(.*)']);

export default clerkMiddleware(async (auth, req) => {
  if (operatorOnly(req) && (req.headers.get('cf-ray') || req.headers.get('cf-connecting-ip'))) {
    return new NextResponse('Not found', { status: 404 });
  }
  if (protectedPage(req) && process.env.DEV_LOGIN_ENABLED !== 'true') await auth.protect();
});

export const config = {
  matcher: ['/((?!_next|index.html|assets/|favicon|share.jpg|.*\\.(?:css|js|png|jpg|jpeg|svg|ico|woff2?|webp|mp3|wav)).*)', '/(api|trpc)(.*)'],
};
