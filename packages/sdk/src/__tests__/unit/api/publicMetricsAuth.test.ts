/**
 * The public metrics send no wallet token.
 *
 * Their routes sit on the BFF, not the API gateway, and nothing behind them
 * reads a token, so a caller with `auth` would only be sending the user's
 * gateway session to a host that has no use for it.
 *
 * This runs the real read and the real `httpRequest`, with only axios mocked,
 * so what is asserted is what would have gone on the wire.
 */

import type { LombardAuth } from '@lombard.finance/sdk-common';
import { Env } from '@lombard.finance/sdk-common';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { axiosFn } = vi.hoisted(() => ({ axiosFn: vi.fn() }));
vi.mock('axios', () => ({ default: axiosFn, isAxiosError: () => false }));

import { getLBTCStats } from '../../../metrics/get-lbtc-stats';

const getToken = vi.fn(async () => 'a-token');
const auth: LombardAuth = { getToken };

/** What each request carried, by URL. */
function sent() {
  return axiosFn.mock.calls.map(([config]) => {
    const { url, headers } = config as {
      url: string;
      headers: Record<string, string>;
    };
    return { url, authorization: headers.Authorization };
  });
}

beforeEach(() => {
  axiosFn.mockReset();
  getToken.mockClear();
  axiosFn.mockImplementation(async () => ({
    status: 200,
    headers: {},
    data: {},
  }));
});

describe('the public metrics', () => {
  it.each([['getLBTCStats', () => getLBTCStats({ env: Env.prod, auth })]])(
    '%s sends no token, even given auth',
    async (_name, read) => {
      // The answer is not shaped for the parser; what was sent is the
      // assertion, and it is made before parsing.
      await read().catch(() => undefined);

      expect(sent().length).toBeGreaterThan(0);
      expect(sent().every((r) => r.authorization === undefined)).toBe(true);
      expect(getToken).not.toHaveBeenCalled();
    },
  );
});
