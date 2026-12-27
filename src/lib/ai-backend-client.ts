import crypto from 'crypto';

export interface AiBackendResponse<T = any> {
  success: boolean;
  ok?: boolean;
  data?: T;
  error?: string;
  source?: 'python' | 'local_fallback';
}

function getAiBackendConfig(): { url: string; secret: string } {
  return {
    url: (process.env.AI_BACKEND_URL || '').trim(),
    secret: (process.env.AI_SERVICE_SECRET || '').trim(),
  };
}

export function isAiBackendEnabled(): boolean {
  const { url, secret } = getAiBackendConfig();
  return Boolean(url && secret);
}

/** Sign the exact method, URL path, millisecond timestamp and serialized body
 * expected by heyprince-ai-backend/app/core/security.py.
 */
export async function callAiBackend<T = any>(
  endpoint: string,
  payload: Record<string, any>,
  options?: { timeoutMs?: number }
): Promise<AiBackendResponse<T>> {
  const { url: backendUrl, secret: serviceSecret } = getAiBackendConfig();
  if (!backendUrl || !serviceSecret) {
    return {
      success: false,
      error: 'AI_BACKEND_URL or AI_SERVICE_SECRET is not configured',
      source: 'local_fallback',
    };
  }

  const cleanBase = backendUrl.replace(/\/+$/, '');
  const cleanEndpoint = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  const targetUrl = `${cleanBase}${cleanEndpoint}`;
  const targetPath = new URL(targetUrl).pathname;
  const method = 'POST';
  const bodyStr = JSON.stringify(payload);
  const timestamp = Date.now().toString();
  const signature = crypto
    .createHmac('sha256', serviceSecret)
    .update(`${method}:${targetPath}:${timestamp}:${bodyStr}`)
    .digest('hex');

  const timeoutMs = Math.max(5_000, Math.min(options?.timeoutMs ?? 52_000, 55_000));
  const controller = new AbortController();
  // Keep the upstream call below Vercel's 60s function ceiling so the route can
  // persist a useful failure status instead of being hard-killed by the platform.
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(targetUrl, {
      method,
      headers: {
        'Content-Type': 'application/json',
        'X-Signature': signature,
        'X-Timestamp': timestamp,
        'User-Agent': 'HeyPrince-NextJS-Client/1.0',
      },
      body: bodyStr,
      signal: controller.signal,
    });

    if (!res.ok) {
      const errText = await res.text();
      return {
        success: false,
        ok: false,
        error: `Python AI backend HTTP ${res.status}: ${errText}`,
        source: 'python',
      };
    }

    return {
      success: true,
      ok: true,
      data: await res.json(),
      source: 'python',
    };
  } catch (err: any) {
    return {
      success: false,
      error: err?.name === 'AbortError'
        ? `Python AI backend timed out after ${Math.round(timeoutMs / 1000)} seconds. Check provider availability and retry after it recovers.`
        : `Network error reaching Python AI backend: ${err?.message || String(err)}`,
      source: 'local_fallback',
    };
  } finally {
    clearTimeout(timeoutId);
  }
}
