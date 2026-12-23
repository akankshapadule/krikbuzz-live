import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  apiClient,
  isAbortError,
  isTimeoutError,
} from '../../src/services/apiClient.ts';

function mockJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('apiClient AbortController, timeout, and error handling', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('classifies raw browser "signal is aborted without reason" as REQUEST_ABORTED', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new DOMException('signal is aborted without reason', 'AbortError');
      })
    );

    let caught: unknown;
    try {
      await apiClient.getChat('demo');
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ApiError);
    expect(isAbortError(caught)).toBe(true);
    expect((caught as ApiError).code).toBe('REQUEST_ABORTED');
    expect((caught as ApiError).message).not.toContain('signal is aborted without reason');
  });

  it('cancels in-flight request cleanly when caller aborts on unmount/match switch and removes listener', async () => {
    const callerController = new AbortController();
    const removeSpy = vi.spyOn(callerController.signal, 'removeEventListener');

    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_input: RequestInfo | URL, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener(
              'abort',
              () => reject(new DOMException('signal is aborted without reason', 'AbortError')),
              { once: true }
            );
          })
      )
    );

    const pending = apiClient.getChat('demo', { signal: callerController.signal });
    callerController.abort();

    let caught: unknown;
    try {
      await pending;
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ApiError);
    expect(isAbortError(caught)).toBe(true);
    expect(isTimeoutError(caught)).toBe(false);
    expect((caught as ApiError).code).toBe('REQUEST_ABORTED');
    expect(removeSpy).toHaveBeenCalledWith('abort', expect.any(Function));
  });

  it('short-circuits pre-aborted signals without calling fetch', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    const preAborted = new AbortController();
    preAborted.abort();

    let caught: unknown;
    try {
      await apiClient.getChat('demo', { signal: preAborted.signal });
    } catch (err) {
      caught = err;
    }

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(isAbortError(caught)).toBe(true);
    expect((caught as ApiError).code).toBe('REQUEST_ABORTED');
  });

  it('turns internal timeout abort into typed REQUEST_TIMEOUT (408) instead of raw browser AbortError', async () => {
    vi.useFakeTimers();

    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_input: RequestInfo | URL, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener(
              'abort',
              () => reject(init.signal?.reason ?? new DOMException('Aborted', 'AbortError')),
              { once: true }
            );
          })
      )
    );

    const pending = apiClient.sendChat('demo', { text: 'Great match!' }, 'jwt-token');
    const expectation = pending.then(
      () => {
        throw new Error('Expected timeout rejection');
      },
      (err: unknown) => err
    );

    await vi.advanceTimersByTimeAsync(25_050);
    const caught = await expectation;

    expect(caught).toBeInstanceOf(ApiError);
    expect(isTimeoutError(caught)).toBe(true);
    expect(isAbortError(caught)).toBe(false);
    expect((caught as ApiError).status).toBe(408);
    expect((caught as ApiError).code).toBe('REQUEST_TIMEOUT');
    expect((caught as ApiError).message).not.toContain('signal is aborted without reason');
  });

  it('does not suppress genuine network failures', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      })
    );

    await expect(apiClient.sendChat('demo', { text: 'Hello' }, 'jwt-token')).rejects.toThrow(
      'Failed to fetch'
    );
  });

  it('preserves real HTTP error statuses and codes (422, 429, 500)', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        mockJsonResponse(
          { error: 'Message rejected by moderation', code: 'CONTENT_MODERATION_REJECTED' },
          422
        )
      )
      .mockResolvedValueOnce(
        mockJsonResponse({ error: 'Rate limit reached', code: 'RATE_LIMITED' }, 429)
      )
      .mockResolvedValueOnce(mockJsonResponse({ error: 'Internal server error.' }, 500));
    vi.stubGlobal('fetch', fetchMock);

    await expect(apiClient.sendChat('demo', { text: 'bad' }, 'jwt')).rejects.toMatchObject({
      status: 422,
      code: 'CONTENT_MODERATION_REJECTED',
      message: 'Message rejected by moderation',
    });
    await expect(apiClient.sendChat('demo', { text: 'spam' }, 'jwt')).rejects.toMatchObject({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Rate limit reached',
    });
    await expect(apiClient.sendChat('demo', { text: 'oops' }, 'jwt')).rejects.toMatchObject({
      status: 500,
      message: 'Internal server error.',
    });
  });

  it('returns persisted message cleanly on successful chat submission', async () => {
    const saved = {
      id: 'chat-ok-1',
      matchId: 'demo',
      userId: 'fan-1',
      userName: 'Aarav',
      userRole: 'fan',
      text: 'Great match! India is playing well.',
      moderationStatus: 'approved',
      createdAt: '2026-12-22T23:30:00.000Z',
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        mockJsonResponse(
          {
            message: saved,
            rateLimit: { limit: 5, remaining: 4, windowSeconds: 10 },
            moderation: { mode: 'gemini', aiEnabled: true },
          },
          201
        )
      )
    );

    const res = await apiClient.sendChat(
      'demo',
      { text: 'Great match! India is playing well.' },
      'jwt-token'
    );
    expect(res.message).toEqual(saved);
    expect(res.moderation?.aiEnabled).toBe(true);
  });

  it('forwards optional clientMessageId in body and Idempotency-Key header', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      mockJsonResponse({
        message: {
          id: 'chat-idem-1',
          matchId: 'demo',
          userId: 'fan-1',
          userName: 'Aarav',
          userRole: 'fan',
          text: 'Six!',
          moderationStatus: 'approved',
          createdAt: '2026-12-22T23:30:00.000Z',
        },
        deduplicated: true,
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    const res = await apiClient.sendChat(
      'demo',
      { text: 'Six!', clientMessageId: 'idem-client-12345' },
      'jwt-token'
    );

    expect(res.deduplicated).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const init = fetchMock.mock.calls[0]?.[1];
    expect(JSON.parse(String(init?.body))).toEqual({
      text: 'Six!',
      clientMessageId: 'idem-client-12345',
    });
    expect((init?.headers as Record<string, string>)['Idempotency-Key']).toBe('idem-client-12345');
  });
});
