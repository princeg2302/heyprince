import { NextRequest, NextResponse } from 'next/server';
import { executeAgentTask } from '@/lib/chief-of-staff/orchestrator';
import { isAuthorizedCronRequest } from '@/lib/cron-auth';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * Backward-compatible workforce cron entry point.
 * All scheduled agent work is recorded by the single Chief of Staff orchestrator.
 */
export async function GET(request: NextRequest) {
  if (!isAuthorizedCronRequest(request)) {
    console.warn('[Cron:CompanyWorkforce] Unauthorized request blocked.');
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const result = await executeAgentTask({
      agentId: 'alex_vance',
      triggerSource: 'cron',
      payload: { workload: 'autonomous_company_cycle' },
    });

    return NextResponse.json(
      {
        success: result.success,
        taskId: result.taskId,
        agentId: result.agentId,
        executionSource: result.data?.executionSource || 'typescript',
        report: result.data,
        message: result.message,
        durationMs: result.durationMs,
      },
      { status: result.success ? 200 : 500 }
    );
  } catch (err: any) {
    console.error('[Cron:CompanyWorkforce] Error:', err);
    return NextResponse.json(
      { success: false, error: err?.message || 'Internal server error' },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  return GET(request);
}
