import { clerkMiddleware, createRouteMatcher } from '@clerk/nextjs/server';
import { NextResponse, type NextRequest, type NextFetchEvent } from 'next/server';

// Pages that need a signed-in visitor. API routes authenticate inside each handler (401 JSON, not redirects).
const protectedPage = createRouteMatcher(['/shop(.*)', '/family(.*)', '/account(.*)']);
// Operator-only surfaces: only over localhost, never through the public tunnel.
const operatorOnly = createRouteMatcher(['/settings/providers(.*)', '/demo/scenarios(.*)', '/api/v1/operator(.*)', '/callback(.*)']);

const withClerk = clerkMiddleware(async (auth, req) => {
  if (operatorOnly(req) && (req.headers.get('cf-ray') || req.headers.get('cf-connecting-ip'))) {
    return new NextResponse('Not found', { status: 404 });
  }
  if (protectedPage(req) && process.env.DEV_LOGIN_ENABLED !== 'true') await auth.protect();
}, {
  // Kin's own pages, never Clerk's hosted Account Portal: they complete Clerk's phone step for the visitor.
  signInUrl: '/sign-in',
  signUpUrl: '/sign-up',
});

export default function proxy(req: NextRequest, event: NextFetchEvent) {
  // Local sessions are still authenticated and authorized by the page/API guards.
  // Avoid Clerk's key discovery and network dependency for the keyless local demo.
  if (process.env.DEV_LOGIN_ENABLED === 'true' && !process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY) {
    if (operatorOnly(req) && (req.headers.get('cf-ray') || req.headers.get('cf-connecting-ip'))) {
      return new NextResponse('Not found', { status: 404 });
    }
    return NextResponse.next();
  }
  return withClerk(req, event);
}

export const config = {
  matcher: ['/((?!_next|index.html|assets/|favicon|share.jpg|.*\\.(?:css|js|png|jpg|jpeg|svg|ico|woff2?|webp|mp3|wav)).*)', '/(api|trpc)(.*)'],
};
