import { Env } from '@lombard.finance/sdk-common';
import axios from 'axios';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  canResolveDepositBtcAddressWithJwt,
  getDepositAssetTypeById,
  resolveDepositBtcAddress,
  resolveDepositBtcAddressWithMetadata,
} from '../../../api-functions/resolveDepositBtcAddress/resolveDepositBtcAddress';
import { ChainId, SUI_MAINNET_CHAIN } from '../../../common/chains';
import { Token } from '../../../tokens/token-addresses';
import { UnauthorizedWalletJwtError } from '../../../utils/err';

vi.mock('axios');
const mockedAxios = vi.mocked(axios);
const post = vi.fn();

/** An axios rejection as the real client raises it: an Error with a response. */
function axiosFailure(status: number, message: string) {
  return Object.assign(new Error(message), {
    isAxiosError: true,
    response: {
      status,
      data: { message },
      headers: { 'content-type': 'application/json' },
    },
  });
}

/**
 * A refusal from an edge in front of the gateway. Over HTTP/2 there is no
 * reason phrase, so browsers report no status text.
 */
function edgeRefusal(
  status: number,
  headers: Record<string, string>,
  data: string,
) {
  return Object.assign(new Error(`Request failed with status code ${status}`), {
    isAxiosError: true,
    response: { status, statusText: '', data, headers },
  });
}

const EDGE_REFUSALS: [string, number, Record<string, string>, string][] = [
  ['an HTML 403', 403, { 'content-type': 'text/html' }, '<HTML>403</HTML>'],
  ['an HTML 401', 401, { 'content-type': 'text/html' }, '<HTML>401</HTML>'],
  ['a plain-text 403', 403, { 'content-type': 'text/plain' }, 'Forbidden'],
  ['an empty 403', 403, {}, ''],
];

const params = {
  address: '0xC1A0000000000000000000000000000000000000',
  chainId: ChainId.ethereum,
  walletJwt: 'token',
  env: Env.stage,
};

beforeEach(() => {
  vi.resetAllMocks();
  post.mockResolvedValue({
    data: { deposit_address: { address: 'bc1qexample' } },
  });
  mockedAxios.post = post as unknown as typeof mockedAxios.post;
});

describe('resolveDepositBtcAddress', () => {
  it('carries the JWT and no signature', async () => {
    const address = await resolveDepositBtcAddress(params);

    expect(address).toBe('bc1qexample');

    const [url, body, config] = post.mock.calls[0];
    expect(url).toBe('v2/addresses/deposit');
    expect(config.baseURL).toBe('https://staging.prod.lombard.finance');
    expect(config.headers.Authorization).toBe('Bearer token');
    expect(body).toEqual({
      chain: 'BLOCKCHAIN_ETHEREUM',
      destination_user_address: params.address,
      destination_asset_type: 'ASSET_TYPE_LBTC',
      nonce: 0,
    });
  });

  it('resolves the v2 host per environment', async () => {
    await resolveDepositBtcAddress({ ...params, env: Env.prod });

    const [, , config] = post.mock.calls[0];
    expect(config.baseURL).toBe('https://api.lombard.finance');
  });

  it('passes the partner, referral and explicit asset address through', async () => {
    await resolveDepositBtcAddress({
      ...params,
      partnerId: 'partner',
      referrerCode: 'ref',
      destinationAssetAddress: '0xa55e7',
    });

    const [, body] = post.mock.calls[0];
    expect(body.partner_id).toBe('partner');
    expect(body.referral_code).toBe('ref');
    expect(body.destination_asset_address).toBe('0xa55e7');
    // The asset type and the asset address are one field on the wire, so
    // carrying both is refused by the route.
    expect(body).not.toHaveProperty('destination_asset_type');
  });

  it('names the asset by type when no explicit address is given', async () => {
    await resolveDepositBtcAddress(params);

    const [, body] = post.mock.calls[0];
    expect(body.destination_asset_type).toBe('ASSET_TYPE_LBTC');
    expect(body).not.toHaveProperty('destination_asset_address');
  });

  it('reaches a token with no asset identifier through an explicit address', async () => {
    await resolveDepositBtcAddress({
      ...params,
      token: Token.wBTC,
      destinationAssetAddress: '0xa55e7',
    });

    const [, body] = post.mock.calls[0];
    expect(body.destination_asset_address).toBe('0xa55e7');
    expect(body).not.toHaveProperty('destination_asset_type');
  });

  it('refuses an answer without an address', async () => {
    post.mockResolvedValue({ data: { deposit_address: {} } });

    await expect(resolveDepositBtcAddress(params)).rejects.toThrow(
      'returned no address',
    );
  });

  it('reports a rejected JWT as UnauthorizedWalletJwtError', async () => {
    post.mockRejectedValue(axiosFailure(401, 'unauthorized'));

    await expect(resolveDepositBtcAddress(params)).rejects.toBeInstanceOf(
      UnauthorizedWalletJwtError,
    );
  });

  // A JWT that does not authorise the requested address is refused with 403,
  // and is the same re-login case for the caller as a refused token.
  it('reports a JWT that does not authorise the address the same way', async () => {
    post.mockRejectedValue(axiosFailure(403, 'permission denied'));

    await expect(resolveDepositBtcAddress(params)).rejects.toBeInstanceOf(
      UnauthorizedWalletJwtError,
    );
  });

  // Only the gateway's JSON is a verdict on the JWT. A block page from an edge
  // in front of it never reached the gateway, and treating it as a refusal
  // would sign the caller out.
  it.each(EDGE_REFUSALS)(
    'reports %s from the edge as a plain error',
    async (_, status, headers, data) => {
      post.mockRejectedValue(edgeRefusal(status, headers, data));

      const error = await resolveDepositBtcAddress(params).catch(e => e);

      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(UnauthorizedWalletJwtError);
      expect(error.message).toBe(`HTTP error ${status}`);
    },
  );

  it('answers a sanctioned destination the same way the v1 route does', async () => {
    post.mockRejectedValue(
      axiosFailure(400, 'destination address is under sanctions'),
    );

    await expect(resolveDepositBtcAddress(params)).resolves.toBe(
      'sanctioned_address',
    );
  });

  // The sanctions refusal is answered with an address whatever status carries
  // it, so it is read before the statuses that mean a refused JWT.
  it('answers a sanctioned destination refused with a 403', async () => {
    post.mockRejectedValue(
      axiosFailure(403, 'destination address is under sanctions'),
    );

    await expect(resolveDepositBtcAddress(params)).resolves.toBe(
      'sanctioned_address',
    );
  });

  // A testnet deployment answers to its mainnet name on this route, which is
  // the mapping most likely to be got wrong by hand.
  it('sends the mainnet identifier for a testnet chain', async () => {
    await resolveDepositBtcAddress({ ...params, chainId: ChainId.holesky });

    const [, body] = post.mock.calls[0];
    expect(body.chain).toBe('BLOCKCHAIN_ETHEREUM');
  });

  it('names the non-EVM chains too', async () => {
    await resolveDepositBtcAddress({ ...params, chainId: SUI_MAINNET_CHAIN });

    const [, body] = post.mock.calls[0];
    expect(body.chain).toBe('BLOCKCHAIN_SUI');
  });

  it('refuses a token it has no identifier for', () => {
    expect(() => getDepositAssetTypeById(Token.wBTC)).toThrow();
  });
});

describe('resolveDepositBtcAddressWithMetadata', () => {
  it('returns the destination the gateway bound the address to', async () => {
    post.mockResolvedValue({
      data: {
        deposit_address: {
          address: 'tb1qexample',
          metadata: {
            destination_chain: 'ethereum_sepolia',
            destination_address: params.address.toLowerCase(),
            destination_asset_address: '0xa55e7',
            nonce: 0,
          },
        },
      },
    });

    await expect(resolveDepositBtcAddressWithMetadata(params)).resolves.toEqual(
      {
        address: 'tb1qexample',
        metadata: {
          destinationChain: 'ethereum_sepolia',
          destinationAddress: params.address.toLowerCase(),
          destinationAssetAddress: '0xa55e7',
        },
      },
    );
  });

  it('has no metadata when the answer carries none', async () => {
    await expect(resolveDepositBtcAddressWithMetadata(params)).resolves.toEqual(
      { address: 'bc1qexample', metadata: undefined },
    );
  });

  it('answers a sanctioned destination without metadata', async () => {
    post.mockRejectedValue(
      axiosFailure(400, 'destination address is under sanctions'),
    );

    await expect(resolveDepositBtcAddressWithMetadata(params)).resolves.toEqual(
      { address: 'sanctioned_address' },
    );
  });
});

describe('canResolveDepositBtcAddressWithJwt', () => {
  it('accepts only pairs the route can name', () => {
    expect(
      canResolveDepositBtcAddressWithJwt(ChainId.ethereum, Token.LBTC),
    ).toBe(true);
    expect(
      canResolveDepositBtcAddressWithJwt(ChainId.holesky, Token.BTCb),
    ).toBe(true);
    // No identifier for the token means the caller keeps to the
    // signature-carrying route.
    expect(canResolveDepositBtcAddressWithJwt(ChainId.ethereum, Token.wBTC)).toBe(
      false,
    );
  });

  it('defaults the token to LBTC', () => {
    expect(canResolveDepositBtcAddressWithJwt(ChainId.base)).toBe(true);
  });
});
