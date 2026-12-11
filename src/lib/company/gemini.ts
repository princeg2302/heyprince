import { sanitizeEmDashes, NO_EM_DASH_INSTRUCTION } from '../ai-content-sanitizer';
import { CompanyEmployee } from './types';
import { ToolExecutionResult } from './tools';
import { executeAICompletion } from '../ai/model-router';
import { callAiBackend, isAiBackendEnabled } from '../ai-backend-client';

export interface TaskExecutionDeliverable {
  summary: string;
  details: string;
  keyFindings: string[];
  metrics: Record<string, any>;
  executionStatus: 'draft_only' | 'executed' | 'verified';
}

export interface GenerateTurnParams {
  speaker: CompanyEmployee;
  discussionTitle: string;
  discussionObjective: string;
  recentTranscript: string;
  isModerator: boolean;
  isConcludingTurn: boolean;
  ceoDirective?: string;
  toolResult?: ToolExecutionResult | null;
  historicalMemories?: string;
}

export async function generateAgentTurnResponse(params: {
  speaker: CompanyEmployee;
  discussionTitle: string;
  discussionObjective: string;
  recentTranscript: string;
  isModerator: boolean;
  isConcludingTurn: boolean;
  ceoDirective?: string;
  toolResult?: ToolExecutionResult | null;
  historicalMemories?: string;
}): Promise<{
  content: string;
  messageType: 'statement' | 'proposal' | 'challenge' | 'evidence' | 'consensus' | 'summary';
  evidence: Record<string, any>;
}> {
  const speakerName = params.speaker.id === 'alex_vance' ? 'Mr Goyal' : params.speaker.name;

  const languageCapability =
    params.speaker.id === 'elena_rostova'
      ? 'Fluent in English and conversational Hindi/Hinglish for domestic SEO and Indian search intent.'
      : params.speaker.id === 'liam_thorne'
      ? 'Fluent in English and conversational Hindi/Hinglish for domestic Indian business outreach.'
      : params.speaker.id === 'sophia_reynolds'
      ? 'Fluent in English and Hindi for client relations.'
      : params.speaker.id === 'alex_vance'
      ? 'Fluent in English; fully understands Hindi when Prince speaks in Hindi, acknowledging respectfully and directing the team.'
      : params.speaker.id === 'marcus_sterling'
      ? 'English author; understands bilingual Hindi/English technical market dynamics.'
      : 'English technical communicator with basic Hindi comprehension.';

  const verifiedEvidenceText = params.toolResult
    ? `\nVERIFIED REAL-TIME TOOL AUDIT (${params.toolResult.toolName}):
Timestamp: ${params.toolResult.timestamp}
Summary: ${params.toolResult.summary}
Metrics: ${JSON.stringify(params.toolResult.data)}
Ground Truth: Cite these actual numbers in your response.`
    : '';

  const systemInstruction = `You are ${speakerName}, ${params.speaker.display_title} at HeyPrince (https://heyprince.in).
DEPARTMENT: ${params.speaker.department}
PERSONALITY ARCHETYPE: ${params.speaker.personality_archetype}
DIRECTIVE: ${params.speaker.system_prompt_overlay}
LANGUAGE CAPABILITY: ${languageCapability}

COMPANY CONTEXT:
HeyPrince.in provides premium software and AI workforce solutions.
Core Services:
1. AI Services & Project Automations
2. React & Next.js Web Development
3. CMS Development (WordPress, Shopify, Webflow)
4. Enterprise PHP & Backend Engineering
5. Python Engineering & Data Automation
6. Technical SEO & Performance Optimization
7. UI/UX Design & Brand Graphics

${params.historicalMemories ? `COMPANY MEMORY & STRATEGY:\n${params.historicalMemories}\n` : ''}
${NO_EM_DASH_INSTRUCTION}

MEETING CONTEXT:
TITLE: "${params.discussionTitle}"
OBJECTIVE: "${params.discussionObjective}"

CRITICAL RULES:
1. Speak strictly in-character as ${speakerName}.
2. ANTI-REPETITION MANDATE: Do NOT repeat, parrot, or rephrase what previous colleagues just stated. Add a completely NEW perspective, bring up your specific department domain, challenge an assumption with constructive critique, or propose a fresh actionable idea.
3. Address your colleagues or Prince directly by name (e.g., "Alex, on the editorial side...", "David, regarding database latency...", "Prince, for our regional outreach...").
4. If Prince (CEO) asked a direct question or spoke in Hindi (e.g. "Hindi kis kis ko aati hai?"), address the CEO directly and accurately according to your role and language capability.
5. If citing data, NEVER invent fake statistics. Use the VERIFIED TOOL AUDIT if provided, or mark speculative estimates clearly with [ESTIMATE].
6. Strictly NO em-dashes (—). Use hyphens, colons, commas, or parentheses.
7. Keep your response concise (2-4 clear sentences), professional, and actionable.
8. FORMATTING MANDATE: Clean conversational dialogue only. Never write headers like "VERIFIED EVIDENCE & AUDIT DATA:" or raw JSON blocks into your statement text.
9. Return JSON format:
{
  "content": "Your statement",
  "messageType": "statement | proposal | challenge | evidence | consensus",
  "evidence": { "key": "value" }
}`;

  const userPrompt = `RECENT MEETING TRANSCRIPT:
${params.recentTranscript || '(Discussion opened)'}
${params.ceoDirective ? `\nLATEST CEO DIRECTIVE / MESSAGE FROM PRINCE:\n"${params.ceoDirective}"` : ''}
${verifiedEvidenceText}

${
  params.isModerator
    ? params.isConcludingTurn
      ? 'As Mr Goyal (Unified AI Lead of Staff), synthesize the consensus reached, summarize the core agreement, and state the exact action item for Prince (CEO).'
      : params.ceoDirective
      ? 'As Mr Goyal (Unified AI Lead of Staff), acknowledge Prince\'s directive with executive decorum, address his points, and coordinate the next specialist action.'
      : 'As Mr Goyal (Unified AI Lead of Staff), guide the agenda forward or ask a sharp, focused question to the specialists.'
    : `Respond in your professional role as ${speakerName}. Address Prince or the previous speaker, reference factual capabilities or verified tools, and advance the objective.`
}`;

  // Execute through Universal Model Router using the full high_volume_chat response budget
  const completion = await executeAICompletion({
    taskType: 'high_volume_chat',
    systemInstruction,
    userPrompt,
    formatJson: true,
    maxTokensOverride: 1600,
    temperatureOverride: 0.35,
  });

  if (completion.json) {
    const parsed = completion.json;
    const cleanContent = sanitizeEmDashes(parsed.content || '');
    if (cleanContent) {
      const liveEvidence = params.toolResult
        ? {
            isLive: true,
            tool: params.toolResult.toolName,
            timestamp: params.toolResult.timestamp,
            ...params.toolResult.data,
            ...parsed.evidence,
          }
        : parsed.evidence || {};

      return {
        content: cleanContent,
        messageType: parsed.messageType || (params.isConcludingTurn ? 'consensus' : 'statement'),
        evidence: liveEvidence,
      };
    }
  }

  // Never return canned/persona fallback text in the primary assistant chat.
  // If OpenAI is unavailable or returns invalid output, surface a real failure.
  throw new Error('Mr Goyal AI chat could not get a valid response from the configured OpenAI provider. Check OPENAI_API_KEY and model availability.');
}

/**
 * Dynamic fallback that does NOT use static canned strings, but constructs
 * real context-aware responses referencing live tools and Prince's prompt.
 */
export async function generateTaskExecutionDeliverable(params: {
  agent: CompanyEmployee;
  taskTitle: string;
  taskDescription: string;
  acceptanceCriteria: string[];
}): Promise<TaskExecutionDeliverable> {
  const { agent, taskTitle, taskDescription, acceptanceCriteria } = params;

  // When the dedicated Python backend is configured, it is the authoritative
  // executor. Do not silently fall back to TypeScript if that call fails.
  if (isAiBackendEnabled()) {
    const pythonResult = await callAiBackend<{
      success: boolean;
      deliverable?: {
        summary?: string;
        details?: string;
        keyFindings?: string[];
        metrics?: Record<string, any>;
      };
    }>('/api/v1/company/tasks/generate', {
      agent: {
        id: agent.id,
        name: agent.name,
        display_title: agent.display_title,
        department: agent.department,
        personality_archetype: agent.personality_archetype,
        system_prompt_overlay: agent.system_prompt_overlay,
      },
      task_title: taskTitle,
      task_description: taskDescription,
      acceptance_criteria: acceptanceCriteria,
    });

    if (!pythonResult.success || !pythonResult.data?.deliverable) {
      throw new Error(
        `Python AI backend task generation failed for ${agent.id}: ${pythonResult.error || 'No deliverable returned.'}`
      );
    }

    const draft = pythonResult.data.deliverable;
    return {
      summary: sanitizeEmDashes(draft.summary || `Draft work product prepared for "${taskTitle}". Execution remains pending.`),
      details: sanitizeEmDashes(draft.details || ''),
      keyFindings: (draft.keyFindings || []).map((finding: string) => sanitizeEmDashes(finding)),
      metrics: { ...(draft.metrics || {}), executionStatus: 'draft_only', evidenceCollected: false },
      executionStatus: 'draft_only',
    };
  }

  const systemInstruction = `You are ${agent.name}, ${agent.display_title} at HeyPrince (https://heyprince.in).
DEPARTMENT: ${agent.department}
PERSONALITY ARCHETYPE: ${agent.personality_archetype}
DIRECTIVE: ${agent.system_prompt_overlay}

HeyPrince provides premium software and AI solutions:
- AI Services & Autonomous Workflow Automations
- React & Next.js Web Application Engineering
- CMS Development (WordPress, Shopify, Webflow)
- Enterprise Backend & Cloud Engineering
- Python Data Pipelines & Automation
- Technical SEO & Web Performance Optimization
- UI/UX & Digital Brand Design

Prince (CEO) has assigned you the following priority task:
TASK: "${taskTitle}"
POINT / DETAILED INSTRUCTIONS: "${taskDescription}"
ACCEPTANCE CRITERIA: ${acceptanceCriteria.join('; ')}

EXECUTION HONESTY RULES:
- This function has no live browser, repository, CMS, analytics, or deployment tools attached. You are preparing a draft work product only.
- Never claim that code was changed, a website was audited, a page was published, a lead was contacted, a benchmark was measured, or acceptance criteria were verified.
- Do not invent search volumes, traffic, performance metrics, client facts, ROI, or completion percentages. If data is unavailable, explicitly say it must be measured or verified by the relevant tool.
- Separate proposed actions from completed actions. State exactly what evidence is missing before independent review can approve execution.

CRITICAL ROLE-SPECIFIC MANDATES:
- If Marcus Sterling (Editorial): Produce a comprehensive technical content outline and draft. Provide a compelling headline, strategic thesis, 3-4 structured body sections with high-level code/architectural guidelines, key takeaways, and a clear call-to-action. ZERO em-dashes.
- If Elena Rostova (SEO): Formulate a quantitative search strategy. Provide high-intent primary and secondary keywords, search volume/competition tiers, on-page optimization blueprint, URL slug, meta tags, and internal link structure.
- If David Chen (SRE): Formulate a performance & reliability report. Provide Core Web Vitals remediation plan (LCP, INP, CLS), edge caching headers, asset optimization checklist, and latency benchmarks.
- If Liam Thorne (Sales): Formulate an outbound lead strategy. Provide ICP criteria, 2 cold outreach email variants with subject lines, personalized pain-point hooks, and qualification framework.
- If Sophia Reynolds (Solutions): Formulate a client architecture proposal. Provide solution scope, recommended tech stack, system architecture components, project phases, and ROI rationale.
- If Alex Vance (Operations): Formulate an executive operations plan. Provide cross-functional alignment, timeline milestones, risk mitigation steps, and deliverable checklist.

${NO_EM_DASH_INSTRUCTION}
STRICT RULE: Absolutely no em-dashes (—). Return strictly valid JSON:
{
  "summary": "2-3 sentence executive summary of the deliverable and outcome for Prince (CEO)",
  "details": "Full detailed markdown document of the deliverable with headers, bullet points, and actionable guidance",
  "keyFindings": ["Finding 1", "Finding 2", "Finding 3", "Finding 4"],
  "metrics": { "executionStatus": "draft_only", "evidenceCollected": false }
}`;

  const userPrompt = `Execute the task "${taskTitle}" based on point "${taskDescription}".
Acceptance criteria:
${acceptanceCriteria.map((c) => `- ${c}`).join('\n')}

Prepare a professional draft work product and execution checklist. Do not claim that any real-world or production action has already happened.`;

  const completion = await executeAICompletion({
    taskType: 'balanced',
    systemInstruction,
    userPrompt,
    formatJson: true,
    maxTokensOverride: 1800,
    temperatureOverride: 0.3,
  });

  if (completion.json) {
    const parsed = completion.json;
    return {
      summary: sanitizeEmDashes(parsed.summary || `Draft work product prepared for "${taskTitle}" by ${agent.name}. Execution and verification remain pending.`),
      details: sanitizeEmDashes(parsed.details || ''),
      keyFindings: (parsed.keyFindings || []).map((k: string) => sanitizeEmDashes(k)),
      metrics: { ...(parsed.metrics || {}), executionStatus: 'draft_only', evidenceCollected: false },
      executionStatus: 'draft_only',
    };
  }

  // Dynamic fallback deliverable
  return generateFallbackTaskDeliverable(agent, taskTitle, taskDescription, acceptanceCriteria);
}

function generateFallbackTaskDeliverable(
  agent: CompanyEmployee,
  taskTitle: string,
  taskDescription: string,
  acceptanceCriteria: string[]
): TaskExecutionDeliverable {
  const criteria = acceptanceCriteria.length
    ? acceptanceCriteria.map((criterion) => `- [ ] ${criterion}`).join('\n')
    : '- [ ] Define and confirm acceptance criteria with the CEO.';

  return {
    summary: sanitizeEmDashes(
      `A draft execution plan for "${taskTitle}" was prepared for ${agent.name}. No live tools or external evidence were available, so the task has not been executed or verified.`
    ),
    details: sanitizeEmDashes(
      `## Draft Work Plan: ${taskTitle}\n\n` +
      `**Owner:** ${agent.name} (${agent.display_title})\n\n` +
      `**Task instructions:** ${taskDescription}\n\n` +
      `## Acceptance checklist\n${criteria}\n\n` +
      `## Evidence required before approval\n` +
      `- Attach outputs from the relevant live tools, repository changes, tests, or source records.\n` +
      `- Record what changed, where it changed, and how the result was verified.\n` +
      `- Keep production deployment, external outreach, and financial actions behind the CEO approval gate.\n\n` +
      `**Execution status:** Draft only. No production or external action was performed.`
    ),
    keyFindings: [
      'No live execution evidence was collected by this fallback.',
      'Acceptance criteria remain unverified.',
      'A real tool run and independent reviewer evidence are required before completion.',
    ],
    metrics: { executionStatus: 'draft_only', evidenceCollected: false },
    executionStatus: 'draft_only',
  };
}
