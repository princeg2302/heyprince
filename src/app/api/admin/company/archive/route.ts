import { NextRequest, NextResponse } from 'next/server';
import { getCurrentAdmin } from '@/lib/admin-db';
import {
  getArchivedCompanyHistory,
  restoreArchivedCompanyHistory,
  type ArchivedHistoryItem,
} from '@/lib/company/db';

export const dynamic = 'force-dynamic';

const RECORD_TYPES: ArchivedHistoryItem['record_type'][] = [
  'discussion',
  'message',
  'company_task',
  'chief_task',
  'activity_log',
];

export async function GET(request: NextRequest) {
  const admin = await getCurrentAdmin();
  if (!admin) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });

  try {
    const params = new URL(request.url).searchParams;
    const limit = Math.max(1, Math.min(200, Number(params.get('limit')) || 100));
    const offset = Math.min(1_000_000, Math.max(0, Number(params.get('offset')) || 0));
    const rows = await getArchivedCompanyHistory(limit + 1, offset);
    const hasMore = rows.length > limit;
    return NextResponse.json({ success: true, items: rows.slice(0, limit), hasMore, nextOffset: offset + Math.min(rows.length, limit) });
  } catch (error: any) {
    console.error('[Company Archive] List failed:', error);
    return NextResponse.json({ success: false, error: error?.message || 'Failed to load archive.' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const admin = await getCurrentAdmin();
  if (!admin) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });

  try {
    const body = await request.json();
    const recordType = body?.recordType as ArchivedHistoryItem['record_type'];
    const id = typeof body?.id === 'string' ? body.id : '';
    if (!RECORD_TYPES.includes(recordType) || !id || id.length > 128) {
      return NextResponse.json({ success: false, error: 'A valid recordType and id are required.' }, { status: 400 });
    }

    const restored = await restoreArchivedCompanyHistory(recordType, id);
    if (!restored) return NextResponse.json({ success: false, error: 'Archived record not found or already restored.' }, { status: 404 });
    return NextResponse.json({ success: true, restored: true });
  } catch (error: any) {
    console.error('[Company Archive] Restore failed:', error);
    return NextResponse.json({ success: false, error: error?.message || 'Failed to restore archive item.' }, { status: 500 });
  }
}
