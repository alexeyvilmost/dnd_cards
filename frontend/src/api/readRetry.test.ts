import { describe, expect, it, vi } from 'vitest';
import { newRequestId } from './requestId';
import { AxiosError, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';
import { ApiRequestError, apiClient, formatRequestError } from './client';
import {
  isSafeReadMethod,
  isTransientReadFailure,
  SAFE_READ_MAX_ATTEMPTS,
} from './readRetry';

describe('safe read retry policy', () => {
  it('can issue a version 4 request ID on HTTP without crypto.randomUUID', () => {
    const fill = vi.fn((bytes: Uint8Array) => bytes.fill(0xff));
    vi.stubGlobal('crypto', { getRandomValues: fill });
    try {
      expect(newRequestId()).toBe('ffffffff-ffff-4fff-bfff-ffffffffffff');
      expect(fill).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it('permits only a bounded number of idempotent read attempts', () => {
    expect(SAFE_READ_MAX_ATTEMPTS).toBe(3);
    expect(isSafeReadMethod(undefined)).toBe(true);
    expect(isSafeReadMethod('GET')).toBe(true);
    expect(isSafeReadMethod('head')).toBe(true);
    expect(isSafeReadMethod('post')).toBe(false);
    expect(isSafeReadMethod('PATCH')).toBe(false);
  });

  it('retries transport/throttle/server failures but not client errors or writes', () => {
    expect(isTransientReadFailure('get', undefined)).toBe(true);
    for (const status of [408, 425, 429, 500, 502, 503, 504]) {
      expect(isTransientReadFailure('get', status)).toBe(true);
    }
    expect(isTransientReadFailure('get', 404)).toBe(false);
    expect(isTransientReadFailure('post', 503)).toBe(false);
  });

  it('retries a GET transport failure exactly twice and then succeeds', async () => {
    let attempts = 0;
    const response = await apiClient.get<{ ok: boolean }>('/retry-contract', {
      adapter: async (config: InternalAxiosRequestConfig): Promise<AxiosResponse> => {
        attempts += 1;
        if (attempts < SAFE_READ_MAX_ATTEMPTS) {
          throw new AxiosError('transient transport failure', 'ERR_NETWORK', config);
        }
        return {
          data: { ok: true },
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
        };
      },
    });

    expect(response.data).toEqual({ ok: true });
    expect(attempts).toBe(SAFE_READ_MAX_ATTEMPTS);
  });

  it('keeps the original request id without retrying an unconfirmed write', async () => {
    let attempts = 0;
    await expect(apiClient.post('/retry-contract', { value: 1 }, {
      headers: { 'x-request-id': 'command-01' },
      adapter: async (config: InternalAxiosRequestConfig): Promise<AxiosResponse> => {
        attempts += 1;
        throw new AxiosError('write transport failure', 'ERR_NETWORK', config);
      },
    })).rejects.toMatchObject({name: 'ApiRequestError', requestId: 'command-01'});
    expect(attempts).toBe(1);
  });

  it.each([
    ['worker_42', 'backend_01', 'worker_42'],
    [undefined, 'backend_02', 'backend_02'],
    ['bad\nvalue', 'backend_03', 'backend_03'],
    ['x'.repeat(129), '<bad>', 'command-02'],
  ])('selects a safe reference from the API, headers or client (%s, %s)', async (body, header, expected) => {
    const error = await apiClient.post('/test/command', {}, {
      headers: { 'X-Request-ID': 'command-02' },
      adapter: async config => {
        throw new AxiosError('failed', 'ERR_BAD_RESPONSE', config, undefined, {
          status: 500, statusText: 'Error', headers: { 'x-request-id': header }, config,
          data: {error: 'private message', code: 'run_state_error', request_id: body},
        });
      },
    }).catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(ApiRequestError);
    expect(error).toMatchObject({status: 500, code: 'run_state_error', requestId: expected});
    expect(formatRequestError('Сбой.', error)).toBe(`Сбой. Номер запроса: ${expected}`);
  });

  it('only adds validated references to a player-facing message', () => {
    expect(formatRequestError('Сбой.', new Error('private'))).toBe('Сбой.');
    expect(formatRequestError('Сбой.', new ApiRequestError('private', 500, undefined, undefined, 'x\ny'))).toBe('Сбой.');
  });

  it('preserves actionable create-error metadata returned by the API', async () => {
    let caught: unknown;
    try {
      await apiClient.post('/api/cards', { price: 1_000_001 }, {
        adapter: async (config: InternalAxiosRequestConfig): Promise<AxiosResponse> => {
          const response: AxiosResponse = {
            data: {
              error: 'Цена должна быть больше 0 и не превышать 1 000 000.',
              code: 'constraint_violation',
              field: 'price',
              request_id: 'request-price-test',
            },
            status: 422,
            statusText: 'Unprocessable Entity',
            headers: {},
            config,
          };
          throw new AxiosError('Request failed', 'ERR_BAD_REQUEST', config, undefined, response);
        },
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toMatchObject({
      name: 'ApiRequestError',
      message: 'Цена должна быть больше 0 и не превышать 1 000 000.',
      status: 422,
      code: 'constraint_violation',
      field: 'price',
      requestId: 'request-price-test',
    });
  });
});
