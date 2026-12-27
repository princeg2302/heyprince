import { sanitizeEmDashes, NO_EM_DASH_INSTRUCTION } from '../ai-content-sanitizer';

export type AITaskType =
  | 'high_reasoning'     // Strategic consensus, executive proposals, in-depth blog writing
  | 'balanced'           // Task matrix execution, technical blueprints, SEO plans, SRE audits
  | 'high_volume_chat'   // Company floor discussions, agent debate, 1-on-1 private desk conversation
  | 'memory_learning'    // Extracting daily lessons and learnings into company_memory
  | 'fast_utility';      // Quick parsing, JSON formatting, classification

export interface ModelPreference {
  geminiPreferred: string[];
  geminiFallback: string[];
  openaiPreferred: string;
  maxTokens: number;
  temperature: number;
}

// Model configurations mapped according to task capability. Conversational traffic prefers OpenAI.
export const TASK_MODEL_PREFERENCES: Record<AITaskType, ModelPreference> = {
  high_reasoning: {
    geminiPreferred: ['gemini-3.8-flash', 'gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-1.5-pro'],
    geminiFallback: ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-1.5-flash'],
    openaiPreferred: 'gpt-4o',
    maxTokens: 2500,
    temperature: 0.35,
  },
  balanced: {
    geminiPreferred: ['gemini-3.8-flash', 'gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-3.5-flash-lite'],
    geminiFallback: ['gemini-3.1-flash-lite', 'gemini-1.5-flash'],
    openaiPreferred: 'gpt-4o-mini',
    maxTokens: 1500,
    temperature: 0.3,
  },
  high_volume_chat: {
    // OpenAI is attempted first for this profile; Gemini remains only as provider fallback.
    geminiPreferred: [
      'gemini-3.5-flash-lite',
      'gemini-3.1-flash-lite',
      'gemini-2.5-flash-lite',
      'gemini-2.0-flash-lite',
      'gemini-1.5-flash-8b',
    ],
    geminiFallback: ['gemini-3.8-flash', 'gemini-2.5-flash', 'gemini-2.0-flash'],
    openaiPreferred: 'gpt-4o-mini',
    maxTokens: 1600,
    temperature: 0.35,
  },
  memory_learning: {
    geminiPreferred: ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-2.0-flash-lite'],
    geminiFallback: ['gemini-2.5-flash', 'gemini-1.5-flash'],
    openaiPreferred: 'gpt-4o-mini',
    maxTokens: 350,
    temperature: 0.2,
  },
  fast_utility: {
    geminiPreferred: ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-2.0-flash-lite'],
    geminiFallback: ['gemini-2.5-flash'],
    openaiPreferred: 'gpt-4o-mini',
    maxTokens: 300,
    temperature: 0.1,
  },
};

export interface AICompletionParams {
  taskType: AITaskType;
  systemInstruction?: string;
  userPrompt: string;
  formatJson?: boolean;
  maxTokensOverride?: number;
  temperatureOverride?: number;
  timeoutMs?: number;
}

export interface AICompletionResult {
  text: string;
  json?: any;
  provider: 'gemini_primary' | 'gemini_backup' | 'openai' | 'fallback';
  model: string;
  durationMs: number;
  error?: string;
}

function sanitizeProviderError(raw: string): string {
  return raw
    .replace(/(key|token|secret|password)=([^&\s]+)/gi, '$1=[REDACTED]')
    .replace(/AIza[0-9A-Za-z_-]{10,}/g, '[REDACTED_GEMINI_KEY]')
    .replace(/sk-[0-9A-Za-z_-]{10,}/g, '[REDACTED_OPENAI_KEY]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 240);
}

function getAvailableKeys() {
  const primaryKey = process.env.GEMINI_API_KEY_1?.trim() || process.env.GEMINI_API_KEY?.trim();
  const backupKey = process.env.GEMINI_API_KEY_2?.trim();
  const openaiKey = process.env.OPENAI_API_KEY?.trim();
  const customOpenAiModel = process.env.OPENAI_MODEL?.trim();

  const geminiKeys: { label: 'gemini_primary' | 'gemini_backup'; key: string }[] = [];
  if (primaryKey && primaryKey.length > 5) {
    geminiKeys.push({ label: 'gemini_primary', key: primaryKey });
  }
  if (backupKey && backupKey.length > 5) {
    geminiKeys.push({ label: 'gemini_backup', key: backupKey });
  }

  return { geminiKeys, openaiKey, customOpenAiModel };
}

function extractJsonPayload(text: string): any {
  let cleaned = text.trim();
  const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
  if (fenceMatch) {
    cleaned = fenceMatch[1].trim();
  }
  try {
    return JSON.parse(cleaned);
  } catch {
    return null;
  }
}

/**
 * Universal multi-provider, multi-key, task-based AI router.
 * Automatically chooses models by task requirements. OpenAI is attempted first; Gemini is a secondary provider fallback.
 */
export async function executeAICompletion(
  params: AICompletionParams
): Promise<AICompletionResult> {
  const startTime = Date.now();
  const { geminiKeys, openaiKey, customOpenAiModel } = getAvailableKeys();
  const preference = TASK_MODEL_PREFERENCES[params.taskType] || TASK_MODEL_PREFERENCES.balanced;

  const effectiveSystem = params.systemInstruction
    ? `${params.systemInstruction}\n\n${NO_EM_DASH_INSTRUCTION}`
    : NO_EM_DASH_INSTRUCTION;

  const maxTokens = params.maxTokensOverride || preference.maxTokens;
  const temperature = params.temperatureOverride !== undefined ? params.temperatureOverride : preference.temperature;
  const timeoutMs = params.timeoutMs || 15000;

  const allGeminiModels = Array.from(
    new Set([...preference.geminiPreferred, ...preference.geminiFallback])
  );
  const providerErrors: string[] = [];

  // -------------------------------------------------------------------------
  // 1. OpenAI is the primary conversational model. Gemini is never preferred for chat.
  // -------------------------------------------------------------------------
  if (openaiKey) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs + 3000);
    const targetOpenAiModel = customOpenAiModel || preference.openaiPreferred || 'gpt-4o-mini';
    try {
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${openaiKey}`,
        },
        signal: controller.signal,
        body: JSON.stringify({
          model: targetOpenAiModel,
          messages: [
            { role: 'system', content: effectiveSystem },
            {
              role: 'user',
              content: params.formatJson
                ? `${params.userPrompt}\n\nIMPORTANT: Respond strictly in valid JSON format.`
                : params.userPrompt,
            },
          ],
          temperature,
          max_tokens: maxTokens,
          ...(params.formatJson ? { response_format: { type: 'json_object' } } : {}),
        }),
      });

      if (res.ok) {
        const data = await res.json();
        const rawText = data?.choices?.[0]?.message?.content;
        if (rawText) {
          const cleanText = sanitizeEmDashes(rawText.trim());
          const jsonResult = params.formatJson ? extractJsonPayload(cleanText) : undefined;

          return {
            text: cleanText,
            json: jsonResult,
            provider: 'openai',
            model: targetOpenAiModel,
            durationMs: Date.now() - startTime,
          };
        }
        providerErrors.push(`OpenAI (${targetOpenAiModel}): empty response content`);
      } else {
        const errBody = sanitizeProviderError(await res.text().catch(() => ''));
        providerErrors.push(`OpenAI (${targetOpenAiModel}) HTTP ${res.status}: ${errBody}`);
      }
    } catch (err: any) {
      const msg = sanitizeProviderError(err?.name === 'AbortError' ? 'request timed out' : err?.message || String(err));
      providerErrors.push(`OpenAI (${targetOpenAiModel}): ${msg}`);
    } finally {
      clearTimeout(timeoutId);
    }
  } else {
    providerErrors.push('OPENAI_API_KEY is not configured');
  }

  // Chat is OpenAI-only. Do not silently switch the user's primary assistant to Gemini.
  if (params.taskType !== 'high_volume_chat') {
    // -------------------------------------------------------------------------
    // 2. Gemini is a compatibility fallback only; chat defaults to OpenAI
    // -------------------------------------------------------------------------
    for (const geminiEntry of geminiKeys) {
      for (const model of allGeminiModels) {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
        try {
          const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
          const res = await fetch(url, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-goog-api-key': geminiEntry.key,
            },
            signal: controller.signal,
            body: JSON.stringify({
              contents: [{ role: 'user', parts: [{ text: params.userPrompt }] }],
              systemInstruction: { parts: [{ text: effectiveSystem }] },
              generationConfig: {
                temperature,
                maxOutputTokens: maxTokens,
                ...(params.formatJson ? { responseMimeType: 'application/json' } : {}),
              },
            }),
          });

          if (!res.ok) {
            const errBody = sanitizeProviderError(await res.text().catch(() => ''));
            providerErrors.push(`${geminiEntry.label} (${model}) HTTP ${res.status}: ${errBody}`);
            // Auth error applies to the entire key; move directly to the next key.
            if (res.status === 401 || res.status === 403 || res.status === 400) {
              break;
            }
            // For 404, 429, or 5xx, try the next candidate model.
            continue;
          }

          const data = await res.json();
          const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
          if (!rawText) {
            providerErrors.push(`${geminiEntry.label} (${model}): empty candidate text`);
            continue;
          }

          const cleanText = sanitizeEmDashes(rawText.trim());
          const jsonResult = params.formatJson ? extractJsonPayload(cleanText) : undefined;

          return {
            text: cleanText,
            json: jsonResult,
            provider: geminiEntry.label,
            model,
            durationMs: Date.now() - startTime,
          };
        } catch (err: any) {
          const msg = sanitizeProviderError(err?.name === 'AbortError' ? 'request timed out' : err?.message || String(err));
          providerErrors.push(`${geminiEntry.label} (${model}): ${msg}`);
          continue;
        } finally {
          clearTimeout(timeoutId);
        }
      }
    }
  }

  const errorSummary = providerErrors.length > 0 ? providerErrors.join(' | ') : 'No AI provider keys configured';
  console.warn(`[ModelRouter] All eligible providers failed for taskType=${params.taskType}: ${errorSummary}`);

  // -------------------------------------------------------------------------
  // 3. Graceful Fallback if all providers are offline or exhausted
  // -------------------------------------------------------------------------
  return {
    text: '',
    json: null,
    provider: 'fallback',
    model: 'none',
    durationMs: Date.now() - startTime,
    error: errorSummary,
  };
}
