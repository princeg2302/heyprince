import {
  getAllEmployees,
  createCompanyTask,
  getCompanyTasks,
  hasRecentCompanyTaskFingerprint,
  updateEmployeeStatus,
  getLatestDiscussionForRoom,
} from './db';
import {
  auditLiveWebsiteLatency,
  auditLiveDatabaseSeo,
  auditLiveLeadIntelligence,
} from './tools';
import {
  processCompanyTask,
  advanceDiscussionTurn,
  finishAndSynthesizeDiscussion,
} from './orchestrator';
import { recordCompanyMemory } from './memory';
import { withWorkerLease } from '@/lib/outreach/db';

export interface AutonomousCycleReport {
  timestamp: string;
  auditsExecuted: {
    websiteLatency: { averageMs: number; slowRoutes: number };
    seoAudit: { audited: number; missingMeta: number };
    leadAudit: { totalBusinesses: number };
  };
  actionsTaken: Array<{
    type: 'task_created' | 'task_processed' | 'discussion_initiated' | 'memory_recorded';
    title: string;
    department: string;
    details: Record<string, any>;
  }>;
  summary: string;
}

let lastCycleRunTime = 0;
let isRunningCycle = false;

export async function triggerOpportunisticAutonomousCycle(minIntervalMs = 10 * 60 * 1000): Promise<boolean> {
  const now = Date.now();
  if (isRunningCycle || (now - lastCycleRunTime) < minIntervalMs) {
    return false;
  }

  isRunningCycle = true;
  try {
    await runAutonomousCompanyCycle();
    lastCycleRunTime = Date.now();
    return true;
  } catch (err) {
    console.warn('[Opportunistic Pulse] Autonomous cycle warning:', err);
    return false;
  } finally {
    isRunningCycle = false;
  }
}

async function runAutonomousCompanyCycleUnlocked(): Promise<AutonomousCycleReport> {
  const timestamp = new Date().toISOString();
  const actionsTaken: AutonomousCycleReport['actionsTaken'] = [];

  // 1. David Chen (Infrastructure) Autonomous Audit
  const latencyAudit = await auditLiveWebsiteLatency('david_chen');
  const slowCount = latencyAudit.data.slowOrFailingCount || 0;

  if (slowCount > 0) {
    const affectedRoutes = (latencyAudit.data.allRoutes || [])
      .filter((route: any) => route.responseTimeMs > 1500 || !route.ok)
      .map((route: any) => ({
        route: String(route.route),
        status: Number(route.status || 0),
        state: route.ok ? 'slow' : 'failed',
      }))
      .sort((a: any, b: any) => a.route.localeCompare(b.route));
    const issueFingerprint = `latency:${JSON.stringify(affectedRoutes.length ? affectedRoutes : { slowCount })}`;
    const fallbackTitle = `Remediate Latency Baseline: ${slowCount} flagged routes`;
    const alreadyTracked = await hasRecentCompanyTaskFingerprint(issueFingerprint, fallbackTitle, 7);

    if (!alreadyTracked) {
      const task = await createCompanyTask({
        assignedTo: 'david_chen',
        assignedBy: 'alex_vance',
        reviewerId: 'alex_vance',
        title: fallbackTitle,
        description: `Autonomous probe detected ${slowCount} routes with latency > 1500ms. Analyze server queries and tune caching headers.`,
        acceptanceCriteria: [
          'Verify TTFB on all core routes stays under 500ms',
          'Ensure zero HTTP 4xx/5xx responses',
        ],
        priority: 'high',
        executionPayload: { issueFingerprint, affectedRoutes },
      });

      actionsTaken.push({
        type: 'task_created',
        title: task.title,
        department: 'Infrastructure',
        details: { taskId: task.id, slowCount, issueFingerprint },
      });
    }
  }

  // 2. Elena Rostova (Growth & SEO) Autonomous Audit
  const seoAudit = await auditLiveDatabaseSeo('elena_rostova');
  const missingMeta = seoAudit.data.missingMetaDescriptionCount || 0;

  if (missingMeta > 0) {
    const missingMetaSlugs = (seoAudit.data.missingMetaSlugs || []).map(String).sort();
    const issueFingerprint = `seo-meta:${JSON.stringify(missingMetaSlugs.length ? missingMetaSlugs : { missingMeta })}`;
    const fallbackTitle = `SEO Metadata Optimization: ${missingMeta} articles needing descriptions`;
    const alreadyTracked = await hasRecentCompanyTaskFingerprint(issueFingerprint, fallbackTitle, 7);

    if (!alreadyTracked) {
      const task = await createCompanyTask({
        assignedTo: 'elena_rostova',
        assignedBy: 'alex_vance',
        reviewerId: 'marcus_sterling',
        title: fallbackTitle,
        description: `Automated audit identified ${missingMeta} published posts lacking dedicated meta descriptions. Author high-CTR meta snippets.`,
        acceptanceCriteria: [
          'Draft compelling 130-155 character meta descriptions for flagged posts',
          'Validate keyword density without keyword stuffing',
        ],
        priority: 'medium',
        executionPayload: { issueFingerprint, missingMetaSlugs },
      });

      actionsTaken.push({
        type: 'task_created',
        title: task.title,
        department: 'Growth',
        details: { taskId: task.id, missingMeta, issueFingerprint },
      });
    }
  }

  // 3. Liam Thorne (Sales & Lead Scout) Intelligence
  const leadAudit = await auditLiveLeadIntelligence('liam_thorne');

  // 4. Autonomous Task Processing: Progress up to 1 pending task
  const allEmployees = await getAllEmployees();
  for (const emp of allEmployees) {
    if (emp.id === 'prince_ceo') continue;
    const tasks = await getCompanyTasks({ assignedTo: emp.id });
    const pending = tasks.find((t) => t.status === 'pending');
    if (pending) {
      const proc = await processCompanyTask(pending.id);
      if (proc.success) {
        actionsTaken.push({
          type: 'task_processed',
          title: pending.title,
          department: emp.department,
          details: { taskId: pending.id, completedBy: emp.id },
        });
        break;
      }
    }
  }

  // 5. Autonomous Floor Discussion Engine (Spontaneous Cross-Agent Collaboration)
  try {
    const activeDiscussion = await getLatestDiscussionForRoom('company_hq');
    if (activeDiscussion && activeDiscussion.status === 'in_progress') {
      if (activeDiscussion.turn_count >= 8) {
        const synth = await finishAndSynthesizeDiscussion(activeDiscussion.id);
        actionsTaken.push({
          type: 'discussion_initiated',
          title: `Synthesized Consensus: ${activeDiscussion.title}`,
          department: 'Executive',
          details: { discussionId: activeDiscussion.id, proposalId: synth.proposalId },
        });
      } else {
        const turnRes = await advanceDiscussionTurn(activeDiscussion.id);
        if (turnRes.success && turnRes.message) {
          actionsTaken.push({
            type: 'discussion_initiated',
            title: `${turnRes.message.sender_name || 'Specialist'} contributed on floor`,
            department: 'Executive',
            details: {
              discussionId: activeDiscussion.id,
              turn: turnRes.turn,
              senderId: turnRes.message.sender_id,
              preview: turnRes.message.content.slice(0, 100),
            },
          });
        }
      }
    } else {
      // Do not manufacture recurring meetings. A new discussion must be opened
      // from a concrete, deduplicated opportunity or an explicit CEO request.
      console.info('[AutonomousWorker] No active discussion. No evidence-backed agenda is queued; skipping meeting creation.');
    }
  } catch (discErr) {
    console.warn('[AutonomousWorker] Discussion engine warning:', discErr);
  }

  // 6. Synchronize Chief of Staff Stats & Activity Logs
  try {
    const { updateAgentExecutionTime, incrementAgentStats, logChiefActivity } = await import('@/lib/chief-of-staff/db');
    await updateAgentExecutionTime('alex_vance', new Date());
    await incrementAgentStats('alex_vance', true, 1, 250);
    await logChiefActivity(
      'alex_vance',
      'info',
      'Autonomous company workforce cycle executed',
      { actionsCount: actionsTaken.length }
    );
  } catch (chiefErr) {
    console.warn('[AutonomousWorker] Chief of Staff stats sync warning:', chiefErr);
  }

  // 7. Record Autonomous Cycle Learning into Company Memory
  await recordCompanyMemory({
    scope: 'company',
    category: 'performance_benchmark',
    insight: `Autonomous company audit cycle executed: Latency avg ${latencyAudit.data.averageLatencyMs}ms, ${missingMeta} SEO opportunities flagged, ${leadAudit.data.totalBusinessesDiscovered} prospect accounts monitored.`,
    metadata: {
      latencyMs: latencyAudit.data.averageLatencyMs,
      missingMeta,
      totalBusinesses: leadAudit.data.totalBusinessesDiscovered,
      actionsCount: actionsTaken.length,
    },
  });

  actionsTaken.push({
    type: 'memory_recorded',
    title: 'Workforce Cycle Performance Benchmark',
    department: 'Executive',
    details: { latencyMs: latencyAudit.data.averageLatencyMs },
  });

  const operationalActions = actionsTaken.filter((action) => action.type !== 'memory_recorded').length;
  const summary = operationalActions > 0
    ? `Autonomous cycle completed: ${operationalActions} operational action(s) executed. Latency: ${latencyAudit.data.averageLatencyMs}ms. SEO gaps: ${missingMeta}. Lead pipeline: ${leadAudit.data.totalBusinessesDiscovered} accounts.`
    : `Audit cycle completed with no remediation or workforce tasks required. No operational actions were taken. Latency: ${latencyAudit.data.averageLatencyMs}ms. SEO gaps: ${missingMeta}. Lead pipeline: ${leadAudit.data.totalBusinessesDiscovered} accounts.`;

  return {
    timestamp,
    auditsExecuted: {
      websiteLatency: {
        averageMs: latencyAudit.data.averageLatencyMs,
        slowRoutes: slowCount,
      },
      seoAudit: {
        audited: seoAudit.data.totalPublishedAudited,
        missingMeta,
      },
      leadAudit: {
        totalBusinesses: leadAudit.data.totalBusinessesDiscovered,
      },
    },
    actionsTaken,
    summary,
  };
}


/**
 * Durable cross-instance lease prevents overlapping cron/manual invocations
 * across separate Vercel serverless instances.
 */
export async function runAutonomousCompanyCycle(): Promise<AutonomousCycleReport> {
  const locked = await withWorkerLease(724202611, runAutonomousCompanyCycleUnlocked);
  if (!locked.acquired || !locked.result) {
    const timestamp = new Date().toISOString();
    return {
      timestamp,
      auditsExecuted: {
        websiteLatency: { averageMs: 0, slowRoutes: 0 },
        seoAudit: { audited: 0, missingMeta: 0 },
        leadAudit: { totalBusinesses: 0 },
      },
      actionsTaken: [],
      summary: 'Skipped: another autonomous workforce cycle already holds the database lock.',
    };
  }
  return locked.result;
}
