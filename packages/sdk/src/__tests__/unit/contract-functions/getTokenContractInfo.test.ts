import { Env } from '@lombard.finance/sdk-common';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { SignerAdapter } from '../../../clients/evm-signer-adapter';
import { makePublicClient } from '../../../clients/public-client';
import { ChainId } from '../../../common/chains';
import {
  getMinRedeemAmount,
  getMintingFee,
  getRedeemFee,
} from '../../../contract-functions/getLBTCMintingFee/getLBTCMintingFee';
import { redeemToken } from '../../../contract-functions/unstakeLBTC/unstakeLBTC';
import { LBTC_ABI } from '../../../tokens/abi/LBTC_ABI';
import STLBTC_ABI from '../../../tokens/abi/STLBTC_ABI';
import { Token } from '../../../tokens/token-addresses';
import { getTokenContractInfo, getTokenInfo } from '../../../tokens/tokens';

const { multicall, readContract } = vi.hoisted(() => ({
  multicall: vi.fn(),
  readContract: vi.fn(),
}));
vi.mock('../../../clients/public-client', () => ({
  makePublicClient: vi.fn(() => ({ multicall, readContract })),
}));

const RPC_URL = 'https://rpc.example.com';
const ASSET_ROUTER = '0x00000000000000000000000000000000000000a5';
const ACCOUNT = '0x00000000000000000000000000000000000000ac';

beforeEach(() => {
  vi.clearAllMocks();
  readContract.mockReset().mockResolvedValue(ASSET_ROUTER);
});

describe('getTokenContractInfo', () => {
  it('asks the given RPC whether LBTC is upgraded', async () => {
    const info = await getTokenContractInfo(
      Token.LBTC,
      ChainId.ethereum,
      Env.prod,
      undefined,
      RPC_URL,
    );

    expect(makePublicClient).toHaveBeenCalledWith({
      chainId: ChainId.ethereum,
      rpcUrl: RPC_URL,
      env: Env.prod,
    });
    expect(info.abi).toBe(STLBTC_ABI);
  });

  it('reads the legacy ABI when the RPC call fails', async () => {
    readContract.mockRejectedValue(new Error('unreachable'));

    const info = await getTokenContractInfo(
      Token.LBTC,
      ChainId.ethereum,
      Env.prod,
      undefined,
      RPC_URL,
    );

    expect(info.abi).toBe(LBTC_ABI);
  });

  it('uses the default RPC without one', async () => {
    await getTokenContractInfo(Token.LBTC, ChainId.ethereum, Env.prod);

    expect(makePublicClient).toHaveBeenCalledWith({
      chainId: ChainId.ethereum,
      rpcUrl: undefined,
      env: Env.prod,
    });
  });
});

describe('readers given an rpcUrl', () => {
  const READS: Record<string, unknown> = {
    getAssetRouter: ASSET_ROUTER,
    maxMintCommission: 10n,
    toNativeCommission: 10n,
    tokenConfig: [20n, 30n, true],
    balanceOf: 0n,
  };
  const COMMON = { chainId: ChainId.ethereum, rpcUrl: RPC_URL, env: Env.prod };

  const rpcUrls = () =>
    new Set(vi.mocked(makePublicClient).mock.calls.map(([{ rpcUrl }]) => rpcUrl));

  beforeEach(() => {
    readContract.mockImplementation(
      async ({ functionName }: { functionName: string }) => READS[functionName],
    );
    multicall.mockResolvedValue([
      { status: 'success', result: Token.LBTC },
      { status: 'success', result: 8 },
    ]);
  });

  it.each([
    ['getMintingFee', () => getMintingFee({ token: Token.LBTC, ...COMMON })],
    ['getRedeemFee', () => getRedeemFee({ token: Token.LBTC, ...COMMON })],
    [
      'getMinRedeemAmount',
      () => getMinRedeemAmount({ token: Token.LBTC, ...COMMON }),
    ],
    [
      'getTokenInfo',
      () => getTokenInfo(Token.LBTC, ChainId.ethereum, Env.prod, RPC_URL),
    ],
  ])('%s reads through no other RPC', async (_, read) => {
    await read();

    expect(rpcUrls()).toEqual(new Set([RPC_URL]));
  });

  // The balance check is the last read before anything is encoded.
  it('redeemToken reads through no other RPC', async () => {
    await expect(
      redeemToken({
        ...COMMON,
        account: ACCOUNT,
        tokenIn: Token.LBTC,
        amount: '1',
        btcAddress: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
        signer: {} as SignerAdapter,
      }),
    ).rejects.toThrow("exceeds the account's balance");

    expect(rpcUrls()).toEqual(new Set([RPC_URL]));
  });
});
