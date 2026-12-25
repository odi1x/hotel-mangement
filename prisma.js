/* global process */
import { PrismaClient } from '@prisma/client';

// The database is Supabase. Its POOLED endpoint runs Supavisor in transaction
// mode, which drops Prisma's server-side prepared statements between queries —
// that produces "prepared statement does not exist" errors (fatal on Node 24,
// which exits on unhandled rejections). Prisma pools its own connections, so for
// LOCAL development only we can point at Supabase's DIRECT endpoint by setting
// USE_DIRECT_URL=true. Hosted servers (Vercel, Railway) never set that flag and
// always use DATABASE_URL (the pooled URL) to respect Supabase's connection
// limits under serverless concurrency.
if (process.env.USE_DIRECT_URL === 'true' && process.env.DIRECT_URL) {
  process.env.DATABASE_URL = process.env.DIRECT_URL;
}

const prisma = new PrismaClient();
export default prisma;
