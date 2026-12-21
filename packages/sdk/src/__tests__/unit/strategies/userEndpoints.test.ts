import axios, { AxiosError, type AxiosResponse } from 'axios';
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

  function failWith(status: number, contentType: string, data: unknown) {
    const response = {
      status,
      statusText: '',
      data,
      headers: { 'content-type': contentType },
      config: {},
    } as AxiosResponse;
    const error = new AxiosError(
      'Request failed',
      'ERR_BAD_REQUEST',
      undefined,
      undefined,
      response,
    );
    vi.spyOn(axios, 'get').mockRejectedValue(error);
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("reports the API's 401 as UnauthorizedWalletJwtError", async () => {
    failWith(401, 'application/json', { error: 'Invalid or expired token' });

    await expect(userAuthorizedGet(url, 'token')).rejects.toBeInstanceOf(
      UnauthorizedWalletJwtError,
    );
  });

  // The axios error carries the request config, Authorization header
  // included, so only its message leaves the function.
  it('reports a 401 served as an HTML page by the edge as a plain error', async () => {
    failWith(401, 'text/html', '<HTML><BODY>401 ERROR</BODY></HTML>');

    const error = await userAuthorizedGet(url, 'token').then(
      () => undefined,
      (e: Error) => e,
    );

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(AxiosError);
    expect(error).not.toBeInstanceOf(UnauthorizedWalletJwtError);
    expect(error?.message).toBe('HTTP error 401');
  });
});
