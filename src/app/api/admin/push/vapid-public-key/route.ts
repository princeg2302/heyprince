import { NextResponse } from 'next/server';
import { getVapidPublicKey } from '@/lib/push/push-service';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    return NextResponse.json({ success: true, publicKey: getVapidPublicKey() });
  } catch (error: any) {
    console.error('[Push] VAPID configuration unavailable:', error?.message);
    return NextResponse.json(
      { success: false, error: 'Push notifications are not configured on the server. Contact the site administrator.' },
      { status: 503 }
    );
  }
}
