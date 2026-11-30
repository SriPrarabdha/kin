import { toNextJsHandler } from 'better-auth/next-js';
import { infra } from '@/lib/server';

export const runtime = 'nodejs';
const h = () => toNextJsHandler(infra().auth);
export const GET = (req: Request) => h().GET(req);
export const POST = (req: Request) => h().POST(req);
