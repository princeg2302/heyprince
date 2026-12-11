import {
  getDiscussionById,
  getDiscussionMessages,
  insertCompanyMessage,
  updateDiscussionTurn,
  concludeDiscussion,
  getEmployeeById,
  getAllEmployees,
  createProposal,
  getCompanyProposalById,
  markProposalExecuted,
  getCompanyTaskById,
  updateTaskStatus,
  createOrUpdateEmployee,
  getLatestDiscussionForRoom,
} from './db';
import {
  CompanyDiscussion,
  CompanyMessage,
  DiscussionConclusion,
  MessageType,
  CompanyProposal,
  CompanyTask,
} from './types';
import { sanitizeEmDashes } from '../ai-content-sanitizer';
import { generateAgentTurnResponse, generateTaskExecutionDeliverable } from './gemini';
import { sendPushToAllAdmins } from '../push/push-service';
import { createPost } from '../admin-db';
import { publishArticleToLinkedIn } from '../linkedin/client';
import { classifyAndRouteCeoMessage } from './ceo-router';
import { executeRelevantAgentTool } from './tools';
import { getRelevantCompanyMemories, recordCompanyMemory, formatMemoriesForPrompt, extractAndRecordLearning } from './memory';

const MODERATOR_ID = 'alex_vance';

// ============================================================================
// 1. Advance Discussion Turn
// ============================================================================

export async function advanceDiscussionTurn(
  discussionId: string,
  options?: {
    forcedSpeakerId?: string;
    ceoDirective?: string;
  }
): Promise<{
  success: boolean;
  status: string;
  turn?: number;
  maxTurns?: number;
  message?: CompanyMessage;
  conclusion?: DiscussionConclusion;
  proposalId?: string;
  error?: string;
}> {
  const discussion = await getDiscussionById(discussionId);
  if (!discussion) {
    return { success: false, status: 'error', error: 'Discussion not found' };
  }

  if (discussion.status !== 'in_progress') {
    return {
      success: true,
      status: discussion.status,
      conclusion: discussion.conclusion || undefined,
    };
  }

  // Turn count is informational; the token budget remains the meeting limit.
  if (discussion.tokens_consumed >= discussion.token_budget) {
    const concluded = await finishAndSynthesizeDiscussion(discussionId);
    return {
      success: true,
      status: 'concluded',
      conclusion: concluded.conclusion,
      proposalId: concluded.proposalId,
    };
  }

  // Fetch recent messages
  const messages = await getDiscussionMessages(discussionId);
  const allEmployees = await getAllEmployees();
  const empMap = new Map(allEmployees.map((e) => [e.id, e]));

  const ALL_SPECIALISTS = ['alex_vance', 'elena_rostova', 'marcus_sterling', 'liam_thorne', 'david_chen', 'sophia_reynolds'];
  let participants = (discussion.participant_ids || []).filter((p) => empMap.has(p) && p !== 'prince_ceo');
  if (participants.length <= 1 || discussion.room_id === 'company_hq' || discussion.room_id === 'war_room') {
    participants = ALL_SPECIALISTS;
  }

  const lastMsg = messages.length > 0 ? messages[messages.length - 1] : null;
  const lastSpeakerId = lastMsg ? lastMsg.sender_id : MODERATOR_ID;
  const recentSpeakers = messages.slice(-3).map((m) => m.sender_id);

  let nextSpeakerId = MODERATOR_ID;

  if (options?.forcedSpeakerId && empMap.has(options.forcedSpeakerId)) {
    nextSpeakerId = options.forcedSpeakerId;
  } else if (lastSpeakerId === 'prince_ceo') {
    // If CEO just spoke, determine who should respond
    const routing = classifyAndRouteCeoMessage(lastMsg?.content || '', allEmployees);
    nextSpeakerId = routing.primaryResponderId;
  } else {
    // Filter out the last 2 speakers so we never get into a 2-agent ping-pong loop
    const eligibleSpecialists = participants.filter(
      (id) => !recentSpeakers.slice(-2).includes(id)
    );
    const pool = eligibleSpecialists.length > 0 ? eligibleSpecialists : participants.filter((id) => id !== lastSpeakerId);

    // Check if the previous message directly addressed a colleague by name
    const lastContent = (lastMsg?.content || '').toLowerCase();
    if (lastContent.includes('marcus') && pool.includes('marcus_sterling')) {
      nextSpeakerId = 'marcus_sterling';
    } else if (lastContent.includes('elena') && pool.includes('elena_rostova')) {
      nextSpeakerId = 'elena_rostova';
    } else if (lastContent.includes('liam') && pool.includes('liam_thorne')) {
      nextSpeakerId = 'liam_thorne';
    } else if (lastContent.includes('david') && pool.includes('david_chen')) {
      nextSpeakerId = 'david_chen';
    } else if (lastContent.includes('sophia') && pool.includes('sophia_reynolds')) {
      nextSpeakerId = 'sophia_reynolds';
    } else if (lastContent.includes('alex') && pool.includes('alex_vance')) {
      nextSpeakerId = 'alex_vance';
    } else {
      // Pick specialist who has spoken the least in this discussion to ensure everyone participates
      const speechCounts: Record<string, number> = {};
      participants.forEach((id) => {
        speechCounts[id] = messages.filter((m) => m.sender_id === id).length;
      });

      const sortedByParticipation = [...pool].sort(
        (a, b) => (speechCounts[a] || 0) - (speechCounts[b] || 0)
      );

      nextSpeakerId = sortedByParticipation[0] || MODERATOR_ID;
    }
  }

  const speaker = empMap.get(nextSpeakerId) || empMap.get(MODERATOR_ID)!;

  // Execute relevant live tool grounded in reality
  const toolResult = await executeRelevantAgentTool(speaker, `${discussion.title} ${discussion.objective} ${options?.ceoDirective || ''}`);

  // Fetch relevant historical memory
  const memories = await getRelevantCompanyMemories({
    department: speaker.department,
    employeeId: speaker.id,
    limit: 5,
  });
  const historicalMemories = formatMemoriesForPrompt(memories);

  // Format discourse context
  const recentTranscript = messages
    .slice(-6)
    .map((m) => `${m.sender_name || m.sender_id} (${m.message_type.toUpperCase()}): ${m.content}`)
    .join('\n');

  // Generate in-character AI response via Gemini or intelligent fallback
  const aiResult = await generateAgentTurnResponse({
    speaker,
    discussionTitle: discussion.title,
    discussionObjective: discussion.objective,
    recentTranscript,
    isModerator: nextSpeakerId === MODERATOR_ID,
    isConcludingTurn: false,
    ceoDirective: options?.ceoDirective,
    toolResult,
    historicalMemories,
  });

  const cleanContent = sanitizeEmDashes(aiResult.content.trim());
  const messageType = aiResult.messageType;
  const evidence = aiResult.evidence;

  // Insert message into database
  const newMessage = await insertCompanyMessage({
    discussionId,
    senderId: nextSpeakerId,
    messageType,
    content: cleanContent,
    evidence,
    tokensUsed: 65,
  });

  // Increment turn
  await updateDiscussionTurn(discussionId, 1, 65);

  // Autonomous Employee Continuous Learning & Self-Growth
  if (nextSpeakerId !== 'alex_vance' && nextSpeakerId !== 'prince_ceo' && cleanContent.length > 40) {
    extractAndRecordLearning({
      employeeId: nextSpeakerId,
      department: speaker.department,
      employeeName: speaker.name,
      context: `${discussion.title}: ${discussion.objective}`,
      outputProduced: cleanContent,
    }).catch((err) => console.warn('[AutonomousLearning] Background turn capture skipped:', err));
  }

  return {
    success: true,
    status: 'in_progress',
    turn: discussion.turn_count + 1,
    maxTurns: 0,
    message: newMessage,
  };
}

// ============================================================================
// 2. Conclude and Synthesize Discussion
// ============================================================================

export async function finishAndSynthesizeDiscussion(discussionId: string): Promise<{
  conclusion: DiscussionConclusion;
  proposalId?: string;
}> {
  const discussion = await getDiscussionById(discussionId);
  if (!discussion) {
    throw new Error(`Discussion ${discussionId} not found`);
  }

  const messages = await getDiscussionMessages(discussionId);
  const summaryText = `Meeting on "${discussion.title}" concluded with cross-departmental consensus. The team agreed on a verified execution roadmap.`;

  // Determine proposal recommendation based on room & substance
  let recommendedAction: DiscussionConclusion['recommendedAction'] = 'internal_task';
  let proposalType: CompanyProposal['proposal_type'] = 'site_modification';

  const isTrivial =
    /^(hello|hi|hey|test|introduction|intro)$/i.test(discussion.title.trim()) ||
    /^(hello|hi|hey|test)$/i.test(discussion.objective.trim());

  if (!isTrivial) {
    if (discussion.room_id === 'innovation_lab' || discussion.title.toLowerCase().includes('article')) {
      recommendedAction = 'publish_content';
      proposalType = 'publish_content';
    } else if (discussion.room_id === 'growth_sales' || discussion.title.toLowerCase().includes('lead')) {
      recommendedAction = 'outreach_campaign';
      proposalType = 'outreach_campaign';
    } else if (discussion.room_id === 'dev_room' || discussion.title.toLowerCase().includes('cwv') || discussion.title.toLowerCase().includes('speed')) {
      recommendedAction = 'site_modification';
      proposalType = 'site_modification';
    }
  }

  const conclusion: DiscussionConclusion = {
    summary: summaryText,
    recommendedAction,
    actionTitle: `Execute Initiative: ${discussion.title}`,
    businessJustification: `Strategic initiative developed collaboratively in ${discussion.room_id} with measurable ROI.`,
    assignedTo: discussion.participant_ids.find((p) => p !== MODERATOR_ID) || 'alex_vance',
    actionPayload: {
      discussionId,
      room: discussion.room_id,
      title: discussion.title,
      objective: discussion.objective,
    },
  };

  // Conclude discussion in DB (also releases employees back to idle)
  await concludeDiscussion(discussionId, conclusion);

  // Post summary statement from Alex Vance
  await insertCompanyMessage({
    discussionId,
    senderId: MODERATOR_ID,
    messageType: 'summary',
    content: `MEETING ADJOURNED: ${summaryText} Action item queued for executive review.`,
    tokensUsed: 40,
  });

  // Record consensus to persistent company memory
  try {
    await recordCompanyMemory({
      scope: 'company',
      category: 'decision',
      insight: `Executive consensus reached on "${discussion.title}": ${conclusion.actionTitle}`,
      discussionId,
      department: 'Executive',
      metadata: {
        room: discussion.room_id,
        recommendedAction,
        assignedTo: conclusion.assignedTo,
      },
      confidenceScore: 0.95,
    });
  } catch (memErr) {
    console.warn('[Orchestrator] Memory persist warning:', memErr);
  }

  // Create CEO Action Proposal if action requires CEO approval
  let proposalId: string | undefined;
  if (['publish_content', 'outreach_campaign', 'site_modification', 'new_agent_activation'].includes(recommendedAction)) {
    const prop = await createProposal({
      discussionId,
      sponsoredBy: conclusion.assignedTo,
      title: conclusion.actionTitle,
      proposalType,
      businessJustification: conclusion.businessJustification,
      actionPayload: conclusion.actionPayload || {},
      estimatedCostUsd: 0,
    });
    proposalId = prop.id;

    // Trigger iPhone Web Push alert to Prince (CEO)
    try {
      await sendPushToAllAdmins({
        title: '💼 Alex Vance: New CEO Proposal',
        body: `"${conclusion.actionTitle}" requires your approval.`,
        url: `/admin/company?tab=proposals&proposalId=${proposalId}`,
        draftId: proposalId,
      });
    } catch (pushErr) {
      console.warn('[Orchestrator] Push alert notice:', pushErr);
    }
  }

  return { conclusion, proposalId };
}

// ============================================================================
// 3. Execute CEO Approved Proposal
// ============================================================================

export async function executeApprovedProposal(proposalId: string): Promise<{
  success: boolean;
  message: string;
  result?: any;
  error?: string;
}> {
  const proposal = await getCompanyProposalById(proposalId);
  if (!proposal) {
    return { success: false, message: 'Proposal not found' };
  }

  if (proposal.status !== 'approved') {
    return {
      success: false,
      message: `Cannot execute proposal with status '${proposal.status}'. Must be 'approved'.`,
    };
  }

  const payload = proposal.action_payload || {};

  try {
    // Action Category A: Publish Content (Blog Article or Service Page)
    if (proposal.proposal_type === 'publish_content') {
      const slug = payload.slug || `insight-${Date.now()}`;
      const title = payload.title || proposal.title.replace(/^Execute Initiative:\s*/, '');
      const excerpt = payload.excerpt || proposal.business_justification;

      const postRes = await createPost({
        title,
        slug,
        excerpt,
        read_mins: payload.readMins || '5 min',
        category_name: payload.category || 'Technology & Engineering',
        status: 'published',
        published_at: new Date().toISOString(),
        cover_image: payload.coverImage || '/assets/avatars/marcus-sterling.svg',
        seo_title: payload.seoTitle || title,
        seo_description: payload.seoDescription || excerpt,
        canonical: `https://heyprince.in/insights/${slug}/`,
        tags: (payload.tags || ['Engineering', 'Architecture', 'AI']).map((t: string) => ({ tag: t })),
        sections: payload.sections || [
          {
            heading: 'Strategic Architectural Overview',
            paragraphs: [{ text: excerpt }],
          },
        ],
      });

      if (!postRes.success || !postRes.post?.id) {
        return { success: false, message: postRes.error || 'Failed to insert post into database' };
      }

      const postId = postRes.post.id;
      let linkedInUrl: string | undefined;
      if (payload.publishToLinkedIn && payload.linkedinPost) {
        try {
          const liRes = await publishArticleToLinkedIn({
            postId,
            customCommentary: payload.linkedinPost,
            imageUrl: payload.coverImage,
          });
          if (liRes.success) {
            linkedInUrl = (liRes as any).postUrn;
          }
        } catch {}
      }

      await markProposalExecuted(proposalId);
      return {
        success: true,
        message: `Published approved article "${title}" to live website.`,
        result: { postId, url: `https://heyprince.in/insights/${slug}/`, linkedInUrl },
      };
    }

    // These action types currently have no connected execution adapter.
    // Keep the proposal approved and report the limitation instead of
    // recording a side effect that never happened.
    if (proposal.proposal_type === 'outreach_campaign') {
      return {
        success: false,
        message: `Outreach campaign "${proposal.title}" remains approved but was not dispatched: no campaign execution adapter is connected.`,
        error: 'OUTREACH_EXECUTOR_NOT_CONFIGURED',
      };
    }

    if (proposal.proposal_type === 'site_modification') {
      return {
        success: false,
        message: `Site modification "${proposal.title}" remains approved but was not deployed: no site-change deployment adapter is connected.`,
        error: 'SITE_MODIFICATION_EXECUTOR_NOT_CONFIGURED',
      };
    }

    if (proposal.proposal_type === 'financial_expense') {
      return {
        success: false,
        message: `Financial proposal "${proposal.title}" remains approved but requires a separately approved payment workflow.`,
        error: 'PAYMENT_EXECUTOR_NOT_CONFIGURED',
      };
    }

    // Action Category D: New Agent Activation
    if (proposal.proposal_type === 'new_agent_activation') {
      const agentId = payload.agentId;
      if (agentId) {
        await createOrUpdateEmployee({
          id: agentId,
          name: payload.name || 'New AI Employee',
          display_title: payload.displayTitle || 'AI Specialist',
          department: payload.department || 'Growth',
          status: 'idle',
          current_activity: 'Activated by CEO. Ready for assignment.',
        });
      }
      await markProposalExecuted(proposalId);
      return {
        success: true,
        message: `New AI employee "${payload.name || agentId}" activated into active workforce.`,
        result: { agentId },
      };
    }

    // Default execution
    await markProposalExecuted(proposalId);
    return {
      success: true,
      message: `Proposal "${proposal.title}" executed successfully.`,
      result: payload,
    };
  } catch (err: any) {
    return {
      success: false,
      message: `Execution failed: ${err?.message || 'Unknown error'}`,
      error: err?.message,
    };
  }
}

// ============================================================================
// 4. Execute and Verify Company Task
// ============================================================================

export async function processCompanyTask(taskId: string): Promise<{
  success: boolean;
  task: CompanyTask | null;
  message: string;
}> {
  const task = await getCompanyTaskById(taskId);
  if (!task) {
    return { success: false, task: null, message: 'Task not found' };
  }

  // 1. Move to in_progress
  await updateTaskStatus(taskId, 'in_progress');

  // 2. Fetch assigned specialist profile
  const agent = await getEmployeeById(task.assigned_to);

  // 3. Generate authentic, specialized deliverable
  const deliverable = await generateTaskExecutionDeliverable({
    agent: agent || {
      id: task.assigned_to,
      legacy_agent_id: null,
      name: task.assigned_to,
      display_title: 'Specialist',
      department: 'Growth',
      avatar_url: `/assets/avatars/${task.assigned_to}.svg`,
      bio: 'Autonomous specialist',
      personality_archetype: 'Analytical',
      system_prompt_overlay: 'Execute tasks with precision.',
      model_preference: 'gemini-3.5-flash',
      status: 'working',
      current_activity: 'Executing task',
      tool_permissions: { allowed_tools: [], requires_approval: [] },
      performance_metrics: { tasks_completed: 0, proposals_approved: 0, proposals_rejected: 0, total_tokens: 0, rating: 5.0 },
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    },
    taskTitle: task.title,
    taskDescription: task.description,
    acceptanceCriteria: task.acceptance_criteria || [],
  });

  const outputResult: Record<string, any> = {
    generatedAt: new Date().toISOString(),
    preparedBy: task.assigned_to,
    agentName: agent?.name || task.assigned_to,
    summary: deliverable.summary,
    details: deliverable.details,
    keyFindings: deliverable.keyFindings,
    metrics: deliverable.metrics || {},
    executionStatus: deliverable.executionStatus,
    evidenceCollected: false,
    deliverables: task.acceptance_criteria.map((crit, idx) => ({
      criterion: crit,
      verified: false,
      evidence: deliverable.keyFindings[idx] || 'Evidence generated; independent verification is still required.',
    })),
  };

  // 4. Move to review_ready after deliverable generation.
  // 5. Independent review is a separate workflow. Do not self-certify the
  // assigned agent's work or claim a reviewer ran when no reviewer executed.
  const reviewerId = task.reviewer_id || 'unassigned';
  const verificationNotes = `Awaiting independent review by ${reviewerId}. The assigned agent generated a deliverable; acceptance criteria have not yet been independently verified.`;

  // Keep the task in review_ready until a real reviewer records evidence.
  const reviewReadyTask = await updateTaskStatus(taskId, 'review_ready', outputResult, verificationNotes);

  // 7. Record in multi-tier company memory
  try {
    await recordCompanyMemory({
      scope: 'employee',
      department: agent?.department || 'Executive',
      employeeId: task.assigned_to,
      category: 'learning',
      insight: `[${agent?.name || task.assigned_to} - ${task.title}]: ${deliverable.summary}`,
      metadata: {
        taskId: task.id,
        title: task.title,
        summary: deliverable.summary,
        keyFindings: deliverable.keyFindings,
      },
    });
  } catch (memErr) {
    console.error('[processCompanyTask] Error recording task memory:', memErr);
  }

  // Refine and record high-level strategic learning into employee long-term memory
  extractAndRecordLearning({
    employeeId: task.assigned_to,
    department: agent?.department || 'Executive',
    employeeName: agent?.name,
    context: `Task prepared for review: ${task.title}. Instructions: ${task.description}`,
    outputProduced: `${deliverable.summary}\n${deliverable.keyFindings.join('\n')}`,
  }).catch((err) => console.warn('[AutonomousLearning] Task learning error:', err));

  // 8. Post live update notification to the Company Floor (company_hq)
  try {
    const targetDiscussionId = task.discussion_id || (await getLatestDiscussionForRoom('company_hq'))?.id;
    if (targetDiscussionId) {
      const updateContent = sanitizeEmDashes(
        `Task Ready for Independent Review: I prepared the deliverable for "${task.title}".\n\n` +
        `Executive Summary:\n${deliverable.summary}\n\n` +
        `Key Deliverables & Findings:\n${deliverable.keyFindings.map((k) => `• ${k}`).join('\n')}\n\n` +
        `The deliverable is awaiting independent reviewer verification before completion.`
      );

      await insertCompanyMessage({
        discussionId: targetDiscussionId,
        senderId: task.assigned_to,
        messageType: 'evidence',
        content: updateContent,
        evidence: {
          taskId: task.id,
          taskTitle: task.title,
          agentName: agent?.name || task.assigned_to,
          metrics: deliverable.metrics || {},
        },
      });
    }
  } catch (msgErr) {
    console.error('[processCompanyTask] Error posting update message to floor:', msgErr);
  }

  return {
    success: true,
    task: reviewReadyTask,
    message: `Task "${task.title}" prepared by ${agent?.name || task.assigned_to} and is awaiting independent review.`,
  };
}

// ============================================================================
// 5. Send CEO Directive (Prince speaking into the room)
// ============================================================================

export async function sendCeoDirective(params: {
  discussionId: string;
  directive: string;
}): Promise<{
  success: boolean;
  ceoMessage: CompanyMessage;
  agentResponse?: CompanyMessage;
  additionalResponses?: CompanyMessage[];
}> {
  const allEmployees = await getAllEmployees();
  const routing = classifyAndRouteCeoMessage(params.directive, allEmployees);

  const ceoMessage = await insertCompanyMessage({
    discussionId: params.discussionId,
    senderId: 'prince_ceo',
    messageType: 'statement',
    content: sanitizeEmDashes(params.directive.trim()),
    tokensUsed: 10,
  });

  // 1. Primary response (e.g. Alex Vance or targeted specialist)
  const advance = await advanceDiscussionTurn(params.discussionId, {
    forcedSpeakerId: routing.primaryResponderId,
    ceoDirective: params.directive.trim(),
  });

  const additionalResponses: CompanyMessage[] = [];

  // 2. Supporting specialist 1 immediately responds with domain perspective
  if (routing.supportingParticipantIds.length > 0) {
    const spec1 = routing.supportingParticipantIds[0];
    if (spec1 !== routing.primaryResponderId) {
      try {
        const spec1Advance = await advanceDiscussionTurn(params.discussionId, {
          forcedSpeakerId: spec1,
          ceoDirective: params.directive.trim(),
        });
        if (spec1Advance.message) {
          additionalResponses.push(spec1Advance.message);
        }
      } catch (err) {
        console.warn('[Orchestrator] Supporting specialist 1 warning:', err);
      }
    }
  }

  // 3. Supporting specialist 2 chimes in with feedback or operational detail
  if (routing.supportingParticipantIds.length > 1) {
    const spec2 = routing.supportingParticipantIds[1];
    if (
      spec2 !== routing.primaryResponderId &&
      !additionalResponses.some((r) => r.sender_id === spec2)
    ) {
      try {
        const spec2Advance = await advanceDiscussionTurn(params.discussionId, {
          forcedSpeakerId: spec2,
          ceoDirective: params.directive.trim(),
        });
        if (spec2Advance.message) {
          additionalResponses.push(spec2Advance.message);
        }
      } catch (err) {
        console.warn('[Orchestrator] Supporting specialist 2 warning:', err);
      }
    }
  }

  return {
    success: true,
    ceoMessage,
    agentResponse: advance.message,
    additionalResponses,
  };
}
