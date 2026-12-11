import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (relativePath) => fs.readFileSync(path.resolve(here, relativePath), 'utf8');
const checks = [];

const worker = read('../lib/company/autonomous-worker.ts');
const db = read('../lib/company/db.ts');
const outreachDb = read('../lib/outreach/db.ts');
const archiveRoute = read('../app/api/admin/company/archive/route.ts');
const archiveUi = read('../app/(payload)/admin/company/CompanyOfficeClient.tsx');
const schema = read('../lib/company/schema.sql');
const chiefOrchestrator = read('../lib/chief-of-staff/orchestrator.ts');
const companyGemini = read('../lib/company/gemini.ts');
const companyOrchestrator = read('../lib/company/orchestrator.ts');
const pythonCompanyApi = read('../../heyprince-ai-backend/app/api/v1/company.py');
const pythonDiscussions = read('../../heyprince-ai-backend/app/company/discussions.py');
const productivityReporter = read('../lib/company/productivity-reporter.ts');
const dailyNewsOrchestrator = read('../lib/daily-news/orchestrator.ts');

checks.push(['worker uses durable database lease', worker.includes('withWorkerLease')]);
checks.push(['latency and SEO tasks use stable issue fingerprints', worker.includes('hasRecentCompanyTaskFingerprint') && worker.includes('issueFingerprint') && db.includes('execution_payload->>\'issueFingerprint\'' )]);
checks.push(['SEO audit exposes exact missing-meta slugs', read('../lib/company/tools.ts').includes('missingMetaSlugs')]);
checks.push(['task deliverables cannot claim unverified execution', companyGemini.includes("executionStatus: 'draft_only'") && companyGemini.includes('This function has no live browser, repository, CMS, analytics, or deployment tools attached') && companyGemini.includes('Never claim that code was changed') && companyOrchestrator.includes('evidenceCollected: false')]);
checks.push(['company task AI uses authenticated Python backend when configured', companyGemini.includes('callAiBackend') && companyGemini.includes('/api/v1/company/tasks/generate') && pythonCompanyApi.includes('@router.post("/tasks/generate")')]);
checks.push(['lease has expiry heartbeat', outreachDb.includes('company_worker_leases') && outreachDb.includes('heartbeat')]);
checks.push(['worker no longer creates fixed random agendas', !worker.includes('const AGENDAS')]);
checks.push(['discussion reads do not create records implicitly', !db.includes('initialize the primary unified discussion')]);
checks.push(['workforce resumes only the latest active discussion', db.includes("status = 'in_progress' AND archived_at IS NULL")]);
checks.push(['archived discussion/message/task reads are filtered', db.includes('archived_at IS NULL')]);
checks.push(['archive listing and restore functions exist', db.includes('getArchivedCompanyHistory') && db.includes('restoreArchivedCompanyHistory')]);
checks.push(['restore is transactional', db.includes("client.query('BEGIN')") && db.includes("client.query('COMMIT')")]);
checks.push(['archive API checks admin session', archiveRoute.includes('getCurrentAdmin')]);
checks.push(['archive UI supports restore and pagination', archiveUi.includes("activeTab === 'archive'") && archiveUi.includes('handleRestoreArchive') && archiveUi.includes('fetchArchive(false)')]);
checks.push(['base schema defines worker lease table', schema.includes('CREATE TABLE IF NOT EXISTS company_worker_leases')]);
checks.push(['Python backend failures do not silently fall back', chiefOrchestrator.includes('TypeScript fallback is disabled')]);
checks.push(['Daily News generation requires the Python backend when executing', dailyNewsOrchestrator.includes('Python AI backend is required for Daily News generation')]);
checks.push(['Daily News does not silently fall back to TypeScript generation', !dailyNewsOrchestrator.includes('falling back to local TypeScript generator') && !dailyNewsOrchestrator.includes('generateDailyPost(collection.availableItems') && !dailyNewsOrchestrator.includes('generateCustomTopicPost(topicPrompt')]);
checks.push(['Python overview hides archived discussions and tasks', pythonCompanyApi.includes("status = 'in_progress' AND archived_at IS NULL") && pythonCompanyApi.includes('archived_at IS NULL AND status IN')]);
checks.push(['Python discussion engine cannot read archived records', pythonDiscussions.includes('m.archived_at IS NULL') && pythonDiscussions.includes('id = $1 AND archived_at IS NULL')]);
checks.push(['daily reports exclude archived logs and tasks', productivityReporter.includes('archived_at IS NULL AND created_at::date') && productivityReporter.includes('archived_at IS NULL AND status IN')]);

const failures = checks.filter(([, ok]) => !ok);
for (const [name, ok] of checks) console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}`);
console.log(`\n${checks.length - failures.length}/${checks.length} workforce static checks passed.`);
if (failures.length) process.exit(1);
