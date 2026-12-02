export class ApiError extends Error {
  constructor(message, { status = 0, code = 'REQUEST_FAILED' } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

const fallbackMessages = {
  auth: 'We could not sign you in. Check your connection and try again.',
  guest: 'We could not create a guest session. Please try again.',
  search: 'User search is temporarily unavailable. Please try again.',
  message: 'Your message could not be sent. Please try again.',
  call: 'The call could not be started. Check your connection and retry.',
  music: 'The music room could not be joined. Please try again.',
  realtime: 'Realtime connection was interrupted. Retry the connection.',
  api: 'Sync Lounge could not complete that request. Please try again.',
};

const safeHttpMessage = (status, context, responseMessage) => {
  if (status === 401 && context === 'auth') {
    return 'Invalid username or password.';
  }
  if (status === 404 && context === 'search') {
    return 'No matching user was found.';
  }
  if (status === 429) {
    return 'Too many requests. Please wait a moment and retry.';
  }
  if (status >= 500) {
    return 'Sync Lounge is temporarily unavailable. Please try again.';
  }
  if (status >= 400 && typeof responseMessage === 'string') {
    return responseMessage.slice(0, 180);
  }
  return fallbackMessages[context] || fallbackMessages.api;
};

export function getErrorMessage(error, context = 'api') {
  if (error?.code === 'TIMEOUT') {
    return 'The request timed out. Please try again.';
  }
  if (error?.code === 'NETWORK') {
    return fallbackMessages[context] || fallbackMessages.api;
  }
  if (error?.status) {
    return safeHttpMessage(error.status, context, error.message);
  }
  if (error?.name === 'NotAllowedError' || error?.name === 'PermissionDeniedError') {
    return 'Allow microphone and camera access in your browser, then retry the call.';
  }
  if (error?.name === 'NotFoundError') {
    return 'No microphone or camera was found. Check your device and retry.';
  }
  return fallbackMessages[context] || fallbackMessages.api;
}

export function logClientError(context, error) {
  const err = {
    message: error?.code === 'TIMEOUT'
    ? 'Request timed out'
    : error?.status
    ? `HTTP ${error.status}`
    : error?.name === 'AbortError'
    ? 'Request aborted'
    : 'Network request failed',
  };
  console.error('[SyncLounge]', context, err.message);
}

export async function requestJson(
  url,
  options = {},
  { context = 'api', timeoutMs = 12000, slowMs = 3000, onSlow, silent = false } = {}
) {
  const { signal: externalSignal, ...fetchOptions } = options;
  const controller = new AbortController();
  const timeoutError = new ApiError(
    'The request timed out. Please try again.',
    { code: 'TIMEOUT' }
  );
  const timeout = setTimeout(() => controller.abort(timeoutError), timeoutMs);
  const slowTimer = onSlow
    ? setTimeout(onSlow, slowMs)
    : null;
  const abortFromCaller = () => controller.abort(externalSignal.reason);

  if (externalSignal?.aborted) {
    abortFromCaller();
  } else {
    externalSignal?.addEventListener('abort', abortFromCaller, { once: true });
  }

  try {
    const response = await fetch(url, {
      ...fetchOptions,
      signal: controller.signal,
    });
    let payload;
    try {
      payload = await response.json();
    } catch (error) {
      if (controller.signal.aborted) throw error;
      if (response.ok) {
        throw new ApiError('The server returned an invalid response.', {
          code: 'INVALID_RESPONSE',
        });
      }
    }
    if (!response.ok) {
      throw new ApiError(
        safeHttpMessage(response.status, context, payload?.error),
        { status: response.status, code: 'HTTP_ERROR' }
      );
    }
    return payload;
  } catch (error) {
    if (externalSignal?.aborted) throw error;

    const requestError = controller.signal.aborted
      ? timeoutError
      : error instanceof ApiError
      ? error
      : new ApiError(fallbackMessages[context] || fallbackMessages.api, {
          code: 'NETWORK',
        });

    if (!silent && (requestError.code !== 'HTTP_ERROR' || requestError.status >= 500)) {
      logClientError(context, requestError);
    }
    throw requestError;
  } finally {
    clearTimeout(timeout);
    if (slowTimer) clearTimeout(slowTimer);
    externalSignal?.removeEventListener('abort', abortFromCaller);
  }
}
