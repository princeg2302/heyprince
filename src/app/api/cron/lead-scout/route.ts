import { NextRequest, NextResponse } from 'next/server';
import { executeAgentTask } from '@/lib/chief-of-staff/orchestrator';
import { isAuthorizedCronRequest } from '@/lib/cron-auth';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * Backward-compatible Lead Scout cron entry point.
 * Lead Scout now uses the same task lifecycle, execution-source tracking,
 * statistics, and audit trail as every other Chief of Staff agent.
 */
export async function GET(request: NextRequest) {
  if (!isAuthorizedCronRequest(request)) {
    console.warn('[Cron Lead Scout] Unauthorized request blocked.');
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const result = await executeAgentTask({
      agentId: 'lead_scout',
      triggerSource: 'cron',
      payload: { workload: 'scheduled_lead_discovery' },
    });
    const data = result.data || {};

    return NextResponse.json(
      {
        success: result.success,
        taskId: result.taskId,
        agentId: result.agentId,
        executionSource: data.executionSource || 'typescript',
        message: data.summary || result.message,
        scanTarget: data.scanTarget,
        leadsDiscovered: data.leadsDiscovered,
        draftsCreated: data.draftsCreated,
        durationMs: result.durationMs,
        timestamp: new Date().toISOString(),
      },
      { status: result.success ? 200 : 500 }
    );
  } catch (err: any) {
    console.error('[Cron Lead Scout] Automated scan error:', err);
    return NextResponse.json(
      { success: false, error: err?.message || 'Daily Lead Scout execution failed' },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  return GET(request);
}
