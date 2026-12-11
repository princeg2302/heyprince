import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (relativePath: string) => fs.readFileSync(path.resolve(here, relativePath), 'utf8');
const checks: Array<[string, boolean]> = [];

const worker = read('../lib/company/autonomous-worker.ts');
const db = read('../lib/company/db.ts');
const outreachDb = read('../lib/outreach/db.ts');
const archiveRoute = read('../app/api/admin/company/archive/route.ts');
const archiveUi = read('../app/(payload)/admin/company/CompanyOfficeClient.tsx');
const schema = read('../lib/company/schema.sql');
const chiefOrchestrator = read('../lib/chief-of-staff/orchestrator.ts');

checks.push(['worker uses durable database lease', worker.includes('withWorkerLease')]);
checks.push(['lease has expiry heartbeat', outreachDb.includes('company_worker_leases') && outreachDb.includes('heartbeat')]);
checks.push(['worker no longer creates fixed random agendas', !worker.includes('const AGENDAS')]);
checks.push(['discussion reads do not create records implicitly', !db.includes('initialize the primary unified discussion')]);
checks.push(['archived discussion/message/task reads are filtered', db.includes('archived_at IS NULL')]);
checks.push(['archive listing and restore functions exist', db.includes('getArchivedCompanyHistory') && db.includes('restoreArchivedCompanyHistory')]);
checks.push(['restore is transactional', db.includes("client.query('BEGIN')") && db.includes("client.query('COMMIT')")]);
checks.push(['archive API checks admin session', archiveRoute.includes('getCurrentAdmin')]);
checks.push(['archive UI supports restore and pagination', archiveUi.includes("activeTab === 'archive'") && archiveUi.includes('handleRestoreArchive') && archiveUi.includes('fetchArchive(false)')]);
checks.push(['base schema defines worker lease table', schema.includes('CREATE TABLE IF NOT EXISTS company_worker_leases')]);
checks.push(['Python backend failures do not silently fall back', chiefOrchestrator.includes('TypeScript fallback is disabled')]);

const failures = checks.filter(([, ok]) => !ok);
for (const [name, ok] of checks) {
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}`);
}
console.log(`\\n${checks.length - failures.length}/${checks.length} workforce static checks passed.`);
if (failures.length) process.exit(1);
