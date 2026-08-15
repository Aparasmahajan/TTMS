import { NextResponse } from 'next/server';
import { withAuth } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = withAuth(async ({ runtime, actor }) => {
  const data = await runtime.services.admin.export(actor);
  return new NextResponse(JSON.stringify(data, null, 2), {
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'content-disposition': `attachment; filename="ttms-export-${new Date().toISOString().slice(0, 10)}.json"`,
    },
  });
});
