import axios, {
  AxiosError,
  type AxiosResponse,
  type InternalAxiosRequestConfig,
} from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ChainId } from '../../../common/chains';
import {
  getVaultBlockchainParam,
  UnauthorizedWalletJwtError,
  userAuthorizedGet,
} from '../../../strategies/lib/metrics/userEndpoints';

describe('getVaultBlockchainParam', () => {
  it('maps mainnets to their legacy BLOCKCHAIN_* identifiers', () => {
    expect(getVaultBlockchainParam(ChainId.ethereum)).toBe('BLOCKCHAIN_ETHEREUM');
    expect(getVaultBlockchainParam(ChainId.base)).toBe('BLOCKCHAIN_BASE');
  });

  it('maps testnets to their network-specific identifiers', () => {
    // Ethereum Sepolia hosts the testnet BTCoc strategy; the vault-manager
    // rejects it under the mainnet identifier, so it must be its own value.
    expect(getVaultBlockchainParam(ChainId.sepolia)).toBe(
      'BLOCKCHAIN_ETHEREUM_SEPOLIA',
    );
    expect(getVaultBlockchainParam(ChainId.baseSepoliaTestnet)).toBe(
      'BLOCKCHAIN_BASE_SEPOLIA',
    );
  });

  it('throws for a chain the vault-manager has no identifier for', () => {
    expect(() => getVaultBlockchainParam(ChainId.avalanche)).toThrow(
      /not configured for chain id/,
    );
  });
});

describe('userAuthorizedGet', () => {
  const url = 'https://api.example/v2/vaults/strategies/0x1/users/0x2';
  const config = {
    headers: { Authorization: 'Bearer token' },
  } as unknown as InternalAxiosRequestConfig;

  function respondWith(status: number, contentType: string, data: unknown) {
    const response = {
      status,
      statusText: '',
      data,
      headers: { 'content-type': contentType },
      config,
    } as AxiosResponse;
    return new AxiosError(
      'Request failed',
      'ERR_BAD_REQUEST',
      config,
      undefined,
      response,
    );
  }

  function settle() {
    return userAuthorizedGet(url, 'token').then(
      () => undefined,
      (e: Error) => e,
    );
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("reports the API's 401 as UnauthorizedWalletJwtError", async () => {
    vi.spyOn(axios, 'get').mockRejectedValue(
      respondWith(401, 'application/json', {
        error: 'Invalid or expired token',
      }),
    );

    expect(await settle()).toBeInstanceOf(UnauthorizedWalletJwtError);
  });

  // The axios error holds the request config, Authorization header included,
  // so whatever the failure, only its message leaves the function.
  it.each([
    [
      'an HTML 401 from the edge',
      respondWith(401, 'text/html', '<HTML>401</HTML>'),
      'HTTP error 401',
    ],
    [
      'an HTML 403 from the edge',
      respondWith(403, 'text/html', '<HTML>403</HTML>'),
      'HTTP error 403',
    ],
    [
      "the API's 403",
      respondWith(403, 'application/json', { message: 'permission denied' }),
      'permission denied',
    ],
    [
      'a 5xx',
      respondWith(502, 'text/html', '<HTML>502</HTML>'),
      'HTTP error 502',
    ],
    [
      'a timeout',
      new AxiosError('timeout of 20000ms exceeded', 'ECONNABORTED', config),
      'timeout of 20000ms exceeded',
    ],
  ])(
    'reports %s as a plain error without the request',
    async (_, failure, message) => {
      vi.spyOn(axios, 'get').mockRejectedValue(failure);

      const error = await settle();

      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(AxiosError);
      expect(error).not.toBeInstanceOf(UnauthorizedWalletJwtError);
      expect(error).not.toHaveProperty('config');
      expect(error?.message).toBe(message);
    },
  );
});
