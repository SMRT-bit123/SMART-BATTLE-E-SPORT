export interface SafeApiOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  token?: string | null;
  body?: unknown;
  headers?: Record<string, string>;
}

export interface SafeApiResult<T = Record<string, any>> {
  ok: boolean;
  status: number;
  contentType: string;
  data: (T & { success?: boolean; message?: string; error?: string }) | null;
  errorMessage: string;
}

/**
 * Safely calls an API endpoint, validates HTTP status and Content-Type before
 * parsing JSON, never throws on non-JSON responses, and logs safe diagnostic
 * details without exposing tokens or secrets.
 */
export async function safeApiRequest<T = Record<string, any>>(
  endpoint: string,
  options: SafeApiOptions = {}
): Promise<SafeApiResult<T>> {
  const method = options.method || (options.body !== undefined ? 'POST' : 'GET');
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(options.headers || {}),
  };

  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }

  let payload: string | undefined;
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(options.body);
  }

  try {
    const response = await fetch(endpoint, {
      method,
      headers,
      body: payload,
    });

    const status = response.status;
    const contentType = response.headers.get('content-type') || '';
    const rawText = await response.text();
    const trimmed = rawText.trim();

    let parsed: (T & { success?: boolean; message?: string; error?: string }) | null = null;
    const looksLikeJson =
      contentType.toLowerCase().includes('application/json') ||
      contentType.toLowerCase().includes('+json') ||
      trimmed.startsWith('{') ||
      trimmed.startsWith('[');

    if (trimmed.length > 0 && looksLikeJson) {
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        parsed = null;
      }
    }

    if (!parsed) {
      const safePreview = trimmed.replace(/\s+/g, ' ').slice(0, 120);
      console.error('[API Client] Non-JSON or unreadable API response', {
        endpoint,
        method,
        status,
        contentType: contentType || 'unknown',
        bodyPreview: safePreview || '(empty)',
      });

      let errorMessage = `Unexpected server response (HTTP ${status}). Please try again.`;
      if (status === 404) {
        errorMessage = `API endpoint ${endpoint} was not found (HTTP 404). Please verify the backend API is deployed.`;
      } else if (status === 405) {
        errorMessage = `API endpoint ${endpoint} rejected the ${method} method (HTTP 405).`;
      } else if (status === 401 || status === 403) {
        errorMessage = `Authentication or permission error (HTTP ${status}). Please sign in again.`;
      } else if (status >= 500) {
        errorMessage = `Server returned an unexpected error (HTTP ${status}). Please try again shortly.`;
      }

      return {
        ok: false,
        status,
        contentType,
        data: null,
        errorMessage,
      };
    }

    const isSuccess = response.ok && parsed.success !== false;
    const errorMessage = isSuccess
      ? ''
      : parsed.message || parsed.error || `Request failed (HTTP ${status}).`;

    if (!isSuccess) {
      console.warn('[API Client] Request returned error response', {
        endpoint,
        method,
        status,
        contentType: contentType || 'application/json',
        message: errorMessage,
      });
    }

    return {
      ok: isSuccess,
      status,
      contentType,
      data: parsed,
      errorMessage,
    };
  } catch (err: any) {
    console.error('[API Client] Network request failed', {
      endpoint,
      method,
      error: err?.message || 'Network error',
    });

    return {
      ok: false,
      status: 0,
      contentType: '',
      data: null,
      errorMessage: 'Network error: could not reach the server. Please check your connection and try again.',
    };
  }
}
