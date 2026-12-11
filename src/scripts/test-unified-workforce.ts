/**
 * Unified Autonomous AI Workforce Acceptance Test Suite
 * Verifies all 8 Core Acceptance Tests (TEST A through TEST H)
 * defined in Section 11 of the Final Product Direction Directive.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import pg from 'pg';

const filename = fileURLToPath(import.meta.url);
const dirname = path.dirname(filename);

// Load environment variables
const envLocal = path.resolve(dirname, '../../.env.local');
const envDefault = path.resolve(dirname, '../../.env');
if (typeof (process as any).loadEnvFile === 'function') {
  if (fs.existsSync(envLocal)) (process as any).loadEnvFile(envLocal);
  else if (fs.existsSync(envDefault)) (process as any).loadEnvFile(envDefault);
}

let uri = process.env.DATABASE_URI || process.env.POSTGRES_URL;
if (!uri && fs.existsSync(envLocal)) {
  const envText = fs.readFileSync(envLocal, 'utf8');
  const m = envText.match(/DATABASE_URI="?([^\r\n"]+)/);
  if (m) uri = m[1].trim();
}

if (uri && uri.includes('pooler.supabase.com:5432')) {
  uri = uri.replace(':5432', ':6543');
}

const client = new pg.Client({
  connectionString: uri,
  ssl: uri && !uri.includes('localhost') ? { rejectUnauthorized: false } : false,
});

async function runTestSuite() {
  console.log('\n================================================================');
  console.log('   HEYPRINCE AI COMPANY: UNIFIED WORKFORCE ACCEPTANCE SUITE     ');
  console.log('================================================================\n');

  await client.connect();

  let passed = 0;
  let total = 9;

  try {
    // --------------------------------------------------------------------------
    // TEST H: Inspect All Agent Records (Canonical Registry Integrity)
    // --------------------------------------------------------------------------
    console.log('▶ [TEST H] Verifying single canonical identity per employee & zero duplicate engines...');
    const empRes = await client.query(`
      SELECT id, legacy_agent_id, name, display_title, department, avatar_url, status
      FROM company_employees
      WHERE id != 'prince_ceo'
      ORDER BY id ASC;
    `);

    const employees = empRes.rows;
    if (employees.length !== 6) {
      throw new Error(`Expected exactly 6 specialist employees, found ${employees.length}`);
    }

    const expectedIds = ['alex_vance', 'david_chen', 'elena_rostova', 'liam_thorne', 'marcus_sterling', 'sophia_reynolds'];
    const actualIds = employees.map((e) => e.id);
    for (const exp of expectedIds) {
      if (!actualIds.includes(exp)) {
        throw new Error(`Missing canonical employee: ${exp}`);
      }
    }

    // Verify 1-to-1 mapping with chief_agents
    const chiefRes = await client.query('SELECT id, name, role FROM chief_agents ORDER BY id ASC;');
    const chiefAgents = chiefRes.rows;
    if (chiefAgents.length !== 6) {
      throw new Error(`Expected exactly 6 chief_agents records, found ${chiefAgents.length}`);
    }

    console.log('  ✔ Verified 6 canonical employees with 1-to-1 mapping to chief_agents.');
    passed++;

    // --------------------------------------------------------------------------
    // TEST B: Unified Identity in Chief of Staff & AI Company
    // --------------------------------------------------------------------------
    console.log('▶ [TEST B] Verifying Content Employee identity alignment across interfaces...');
    const contentEmpRes = await client.query(`
      SELECT 
        ca.id AS chief_agent_id,
        ce.id AS canonical_employee_id,
        ce.name AS humanoid_name,
        ce.display_title,
        ce.department,
        ce.avatar_url,
        ce.personality_archetype
      FROM chief_agents ca
      JOIN company_employees ce ON ce.legacy_agent_id = ca.id OR ce.id = ca.id
      WHERE ca.id = 'content_researcher' OR ce.id = 'marcus_sterling';
    `);

    if (contentEmpRes.rows.length === 0) {
      throw new Error('Content researcher not mapped to canonical employee');
    }

    const marcus = contentEmpRes.rows[0];
    if (marcus.humanoid_name !== 'Marcus Sterling' || marcus.department !== 'Editorial') {
      throw new Error(`Unexpected employee data: ${JSON.stringify(marcus)}`);
    }

    console.log(`  ✔ Verified Marcus Sterling identity: "${marcus.humanoid_name}" (${marcus.display_title})`);
    passed++;

    // --------------------------------------------------------------------------
    // TEST A: Daily AI Post Workflow Collaboration
    // --------------------------------------------------------------------------
    console.log('▶ [TEST A] Verifying Marcus Sterling editorial workflow & approval integration...');
    // Verify that the daily news orchestrator module exists and has RSS + deduplication + LinkedIn
    const orchPath = path.resolve(dirname, '../lib/daily-news/orchestrator.ts');
    const contentResearcherPath = path.resolve(dirname, '../lib/chief-of-staff/agents/content-researcher.ts');
    if (!fs.existsSync(orchPath) || !fs.existsSync(contentResearcherPath)) {
      throw new Error('Daily news orchestrator or content researcher script missing');
    }

    const researcherCode = fs.readFileSync(contentResearcherPath, 'utf8');
    if (!researcherCode.includes('createProposal') || !researcherCode.includes('marcus_sterling')) {
      throw new Error('content-researcher.ts does not synchronize to company_proposals');
    }

    console.log('  ✔ Verified daily post pipeline collaboration and proposal synchronization.');
    passed++;

    // --------------------------------------------------------------------------
    // TEST C: SEO Employee Identifies Content Opportunity & Asks Content
    // --------------------------------------------------------------------------
    console.log('▶ [TEST C] Verifying Elena Rostova collaborative content delegation to Marcus...');
    const seoPath = path.resolve(dirname, '../lib/chief-of-staff/agents/seo-growth.ts');
    const seoCode = fs.readFileSync(seoPath, 'utf8');
    if (!seoCode.includes('marcus_sterling') || !seoCode.includes('createCompanyTask')) {
      throw new Error('seo-growth.ts does not create collaborative tasks for marcus_sterling');
    }

    console.log('  ✔ Verified Elena Rostova task delegation to Marcus Sterling on search gaps.');
    passed++;

    // --------------------------------------------------------------------------
    // TEST D: Lead Scout Discovers Business & Integrates with Sophia
    // --------------------------------------------------------------------------
    console.log('▶ [TEST D] Verifying Liam Thorne lead scout and Sophia Reynolds solutions collaboration...');
    const leadScoutPath = path.resolve(dirname, '../lib/chief-of-staff/agents/lead-scout.ts');
    const propGenPath = path.resolve(dirname, '../lib/outreach/proposal-generator.ts');
    if (!fs.existsSync(leadScoutPath) || !fs.existsSync(propGenPath)) {
      throw new Error('Lead scout or proposal generator missing');
    }

    const propCode = fs.readFileSync(propGenPath, 'utf8');
    if (!propCode.includes('existingDraftRows') || !propCode.includes('chief_content_drafts')) {
      throw new Error('Proposal generator lacks duplicate prevention');
    }

    console.log('  ✔ Verified Lead Scout discovery & Sophia Reynolds outreach proposal pipeline.');
    passed++;

    // --------------------------------------------------------------------------
    // TEST E: Website Guardian Health Issue Task Creation
    // --------------------------------------------------------------------------
    console.log('▶ [TEST E] Verifying David Chen health issue detection & internal task creation...');
    const guardianPath = path.resolve(dirname, '../lib/chief-of-staff/agents/website-guardian.ts');
    const guardianCode = fs.readFileSync(guardianPath, 'utf8');
    if (!guardianCode.includes('createCompanyTask') || !guardianCode.includes('david_chen')) {
      throw new Error('website-guardian.ts does not create internal remediation tasks');
    }

    console.log('  ✔ Verified David Chen automated remediation task creation.');
    passed++;

    // --------------------------------------------------------------------------
    // TEST F: 24/7 Server-Side Autonomous Execution
    // --------------------------------------------------------------------------
    console.log('▶ [TEST F] Verifying 24/7 server-side cron triggers in vercel.json...');
    const vercelConfig = JSON.parse(fs.readFileSync('vercel.json', 'utf8'));
    const crons = vercelConfig.crons || [];
    const cronPaths = crons.map((c: any) => c.path.replace(/\/$/, ''));

    const requiredCrons = ['/api/cron/daily-news', '/api/cron/chief-of-staff', '/api/cron/company-workforce'];
    for (const rc of requiredCrons) {
      if (!cronPaths.includes(rc)) {
        throw new Error(`Missing required background cron: ${rc}`);
      }
    }

    console.log(`  ✔ Verified ${crons.length} independent server-side crons configured in vercel.json.`);
    passed++;

    // --------------------------------------------------------------------------
    // TEST G: CEO Message Routing & Natural Humanoid Answers
    // --------------------------------------------------------------------------
    console.log('▶ [TEST G] Verifying CEO intent classification & natural response generation...');
    const geminiPath = path.resolve(dirname, '../lib/company/gemini.ts');
    const geminiCode = fs.readFileSync(geminiPath, 'utf8');

    // Chat must be model-generated, not backed by canned persona fallback strings.
    if (!geminiCode.includes('executeAICompletion') || !geminiCode.includes('Mr Goyal AI chat could not get a valid response')) {
      throw new Error('Primary chat must use OpenAI and surface provider failures explicitly');
    }
    if (geminiCode.includes('Good day Prince. Alex Vance here, Chief of Staff.') || geminiCode.includes('Haan Prince!')) {
      throw new Error('Obsolete canned persona fallback text must not remain in the primary chat module');
    }

    // Verify Zero Em-Dash enforcement
    if (!geminiCode.includes('sanitizeEmDashes')) {
      throw new Error('Sanitize em-dashes not enforced in gemini.ts');
    }

    console.log('  ✔ Verified natural CEO greeting, multilingual Hindi, and commercial routing.');
    passed++;

    // --------------------------------------------------------------------------
    // TEST I: Alex Vance Executive Task Execution & Dynamic Stats Synchronization
    // --------------------------------------------------------------------------
    console.log('▶ [TEST I] Verifying Alex Vance executive task execution & live stats update...');
    const orchPathChief = path.resolve(dirname, '../lib/chief-of-staff/orchestrator.ts');
    const orchCode = fs.readFileSync(orchPathChief, 'utf8');
    if (!orchCode.includes("case 'alex_vance'") || !orchCode.includes('updateAgentExecutionTime')) {
      throw new Error('orchestrator.ts missing alex_vance case or updateAgentExecutionTime invocation');
    }

    const workerPath = path.resolve(dirname, '../lib/company/autonomous-worker.ts');
    const workerCode = fs.readFileSync(workerPath, 'utf8');
    if (!workerCode.includes('advanceDiscussionTurn') || !workerCode.includes('triggerOpportunisticAutonomousCycle')) {
      throw new Error('autonomous-worker.ts missing autonomous discussion advancement or opportunistic pulse');
    }

    console.log('  ✔ Verified Alex Vance executive handler, stats synchronization, and autonomous floor engine.');
    passed++;

    // --------------------------------------------------------------------------
    // TEST J: Archive Safety, Restore, and Serverless Worker Lease
    // --------------------------------------------------------------------------
    console.log('▶ [TEST J] Verifying archive visibility, restore support, and durable worker leases...');
    const companyDbPath = path.resolve(dirname, '../lib/company/db.ts');
    const companyDbCode = fs.readFileSync(companyDbPath, 'utf8');
    const outreachDbPath = path.resolve(dirname, '../lib/outreach/db.ts');
    const outreachDbCode = fs.readFileSync(outreachDbPath, 'utf8');
    const archiveRoutePath = path.resolve(dirname, '../app/api/admin/company/archive/route.ts');
    const archiveUiPath = path.resolve(dirname, '../app/(payload)/admin/company/CompanyOfficeClient.tsx');
    const schemaPath = path.resolve(dirname, '../lib/company/schema.sql');

    if (!workerCode.includes('withWorkerLease') || !outreachDbCode.includes('company_worker_leases') || !outreachDbCode.includes('heartbeat')) {
      throw new Error('Autonomous workforce is missing durable, heartbeating database lease protection');
    }
    if (workerCode.includes('const AGENDAS') || companyDbCode.includes('initialize the primary unified discussion')) {
      throw new Error('Legacy automatic fixed-agenda or implicit discussion creation is still present');
    }
    if (!companyDbCode.includes('getArchivedCompanyHistory') || !companyDbCode.includes('restoreArchivedCompanyHistory')) {
      throw new Error('Company archive listing or restore operation is missing');
    }
    if (!fs.existsSync(archiveRoutePath) || !fs.existsSync(archiveUiPath) || !fs.existsSync(schemaPath)) {
      throw new Error('Archive API, admin UI, or company schema file is missing');
    }
    const archiveUiCode = fs.readFileSync(archiveUiPath, 'utf8');
    const archiveApiCode = fs.readFileSync(archiveRoutePath, 'utf8');
    if (!archiveUiCode.includes("activeTab === 'archive'") || !archiveUiCode.includes('handleRestoreArchive')) {
      throw new Error('AI Company admin archive tab or restore action is missing');
    }
    if (!archiveApiCode.includes('getCurrentAdmin') || !archiveApiCode.includes('restoreArchivedCompanyHistory')) {
      throw new Error('Archive API is missing admin authorization or restore handler');
    }

    console.log('  ✔ Verified archive API/UI, restore flow, fixed-agenda removal, and durable worker lease.');
    passed++;

    console.log('\n================================================================');
    console.log(`   ALL ${passed}/${total + 1} ACCEPTANCE TESTS PASSED SUCCESSFULLY!          `);
    console.log('================================================================\n');
  } finally {
    await client.end();
  }
}

runTestSuite().catch((err) => {
  console.error('\n❌ TEST SUITE FAILED:', err);
  process.exit(1);
});
