# Mr Goyal: Unified AI Lead of Staff

## Product identity

Mr Goyal is the single conversational executive assistant for Prince Goyal. "JARVIS" and "Alex Vance" are legacy names for this same executive orchestration role, not separate user-facing assistants. Keep the legacy database identifier `alex_vance` temporarily so existing foreign keys, discussions, tasks, and history remain intact. The company schema migration renames the visible employee name/title and system prompt to Mr Goyal.

Specialists remain separate execution workers behind Mr Goyal. They are not competing chat personas:
- Content Researcher: research, article drafts, section-aware cover generation, approval-ready content.
- SEO Growth: site/search audits and evidence-backed recommendations.
- Website Guardian: route/health checks and remediation task creation.
- Lead Scout: real prospect discovery/verification and approval-ready outreach drafts.
- Inbound Responder: must be wired to actual inbox/CRM data before it can be described as operational; no canned success replies.

## Chat provider policy

The primary executive chat uses the OpenAI provider through `src/lib/ai/model-router.ts`. The `high_volume_chat` task is OpenAI-only. It must not silently switch to Gemini or return canned persona text when OpenAI is unavailable. Configure `OPENAI_API_KEY` and optionally `OPENAI_MODEL` (default `gpt-4o-mini`) in the Next.js runtime. If OpenAI is unavailable or returns invalid output, surface a visible error so the user knows the assistant did not answer.

Other non-chat background tasks may retain provider fallback behavior until each workflow is migrated and verified separately.

## Real execution contract

Every specialist action must:
1. Be dispatched through a registered tool/workflow, not simulated by a conversational claim.
2. Read real website, CRM, repository, or analytics data relevant to the task.
3. Return a task ID, execution source, timestamps, structured outputs, evidence, and explicit failure reason.
4. Persist the outcome and update task status only after the underlying operation completes.
5. Never fabricate metrics, leads, files, deployments, or successful actions.

## Approval boundaries

Mr Goyal can inspect, plan, research, create drafts, run safe audits, implement changes on a feature branch, run tests, and prepare a pull request. Require Prince's explicit approval before:
- publishing or modifying live public content;
- sending external email, WhatsApp, or social messages;
- destructive database/schema/data operations;
- merging changes to `main` or deploying to production.

## Deployment note

The schema change is included in `src/lib/company/schema.sql` and is idempotent through the existing `migrate:company` workflow. It is not applied to the production database by a Git commit alone. Run the migration only after confirming the configured database target and taking the normal backup/rollback precautions.
