import {
  Env,
  requestWalletChallenge,
  resolveDepositBtcAddress,
  SANCTIONED_ADDRESS,
  verifyWalletSignature,
} from '@lombard.finance/sdk';
import { UnauthorizedWalletJwtError } from '@lombard.finance/sdk/strategies';
import { type IWalletAccount, ProviderErrorReason } from '@tetherto/wdk-wallet';
import {
  AccountRequiredError,
  ProviderError,
  SdaError,
  SdaErrorReason,
  ValueError,
} from '@tetherto/wdk-wallet/protocols';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LombardSdaProtocol } from '../LombardSdaProtocol';

vi.mock('@lombard.finance/sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@lombard.finance/sdk')>()),
  requestWalletChallenge: vi.fn(),
  verifyWalletSignature: vi.fn(),
  resolveDepositBtcAddress: vi.fn(),
}));

const ACCOUNT_ADDRESS = '0x00000000000000000000000000000000000000A1';
const OTHER_ADDRESS = '0x00000000000000000000000000000000000000B2';
const ETHEREUM = 1;
const SEPOLIA = 11155111;
const BASE_SEPOLIA = 84532;
const AVALANCHE_FUJI = 43113;
const SIGNET = 'bitcoin-signet';
const PAYLOAD = 'Sign in to Lombard';
const SIGNATURE = '0xsignature';
const JWT = 'wallet.jwt';
const DEPOSIT_ADDRESS = 'tb1qdeposit';
const LBTC_SEPOLIA = '0x00000000000000000000000000000000000000c1';
const BTCB_SEPOLIA = '0x00000000000000000000000000000000000000c2';
const LBTC_BASE_SEPOLIA = '0x00000000000000000000000000000000000000c3';
const LBTC_ETHEREUM = '0x00000000000000000000000000000000000000c4';

interface Catalog {
  chains: { chain_id: string; name: string; ecosystem: string }[];
  assets: { asset_type: string; chain: string | null; address: string }[];
}

// Avalanche is a known chain with no deposit asset, Katana's testnet is not
// a chain the SDK can name, and Starknet is not EVM even with an id the SDK
// knows: none of them is a route.
const STAGE_CATALOG: Catalog = {
  chains: [
    { chain_id: String(SEPOLIA), name: 'ethereum', ecosystem: 'evm' },
    { chain_id: String(AVALANCHE_FUJI), name: 'avalanche', ecosystem: 'evm' },
    { chain_id: String(BASE_SEPOLIA), name: 'base', ecosystem: 'evm' },
    { chain_id: '129399', name: 'katana', ecosystem: 'evm' },
    { chain_id: '97', name: 'starknet', ecosystem: 'starknet' },
  ],
  assets: [
    { asset_type: 'lbtc', chain: 'ethereum_sepolia', address: LBTC_SEPOLIA },
    { asset_type: 'btcb', chain: 'ethereum_sepolia', address: BTCB_SEPOLIA },
    { asset_type: 'lbtc', chain: 'base_sepolia', address: LBTC_BASE_SEPOLIA },
    { asset_type: 'lbtc', chain: 'katana_tatara', address: LBTC_SEPOLIA },
    { asset_type: 'lbtc', chain: 'starknet_sepolia', address: 'lbtc-starknet' },
  ],
};

const PROD_CATALOG: Catalog = {
  chains: [{ chain_id: String(ETHEREUM), name: 'ethereum', ecosystem: 'evm' }],
  assets: [{ asset_type: 'lbtc', chain: 'ethereum', address: LBTC_ETHEREUM }],
};

let catalog: Catalog;

const fetchMock = vi.fn(async (url: string) => {
  const body = url.endsWith('/v2/chains')
    ? { chains: catalog.chains }
    : { assets: catalog.assets };

  return new Response(JSON.stringify(body), { status: 200 });
});

function createAccount(): IWalletAccount {
  return {
    getAddress: vi.fn(async () => ACCOUNT_ADDRESS),
    sign: vi.fn(async () => SIGNATURE),
  } as unknown as IWalletAccount;
}

function createProtocol(account: IWalletAccount | undefined = createAccount()) {
  return new LombardSdaProtocol(account, { env: Env.stage });
}

function jwtRefusal() {
  return new UnauthorizedWalletJwtError('v2/addresses/deposit');
}

function timeoutError() {
  return new DOMException('The operation timed out.', 'TimeoutError');
}

describe('LombardSdaProtocol', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    catalog = STAGE_CATALOG;
    vi.stubGlobal('fetch', fetchMock);
    vi.mocked(requestWalletChallenge).mockResolvedValue({
      nonce: 'nonce',
      payload: PAYLOAD,
      expiresAt: '2030-01-01T00:00:00Z',
    });
    vi.mocked(verifyWalletSignature).mockResolvedValue({
      kind: 'complete',
      jwt: JWT,
      expiresAt: '2030-01-01T00:00:00Z',
    });
    vi.mocked(resolveDepositBtcAddress).mockResolvedValue(DEPOSIT_ADDRESS);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each(['mainnet', Env.dev, Env.ibc])(
    'refuses an environment other than prod, stage and testnet: %s',
    (env) => {
      expect(
        () => new LombardSdaProtocol(createAccount(), { env: env as Env }),
      ).toThrow(ValueError);
    },
  );

  describe('getSupportedRoutes', () => {
    it('offers the deposit assets the API lists on EVM chains', async () => {
      const routes = await createProtocol().getSupportedRoutes();

      expect(
        routes.map((route) => [
          route.outputAsset?.symbol,
          route.destinationChain,
          route.outputAsset?.address,
        ]),
      ).toEqual([
        ['LBTC', SEPOLIA, LBTC_SEPOLIA],
        ['BTC.b', SEPOLIA, BTCB_SEPOLIA],
        ['LBTC', BASE_SEPOLIA, LBTC_BASE_SEPOLIA],
      ]);
      expect(routes.every((route) => route.reusable)).toBe(true);
      expect(routes[0].sourceChains).toEqual([SIGNET]);
      expect(routes[0].inputTokens[0].token).toBe('BTC');
    });

    it('filters by output asset and destination chain', async () => {
      const protocol = createProtocol();

      const btcb = await protocol.getSupportedRoutes({ outputAsset: 'BTC.b' });
      const base = await protocol.getSupportedRoutes({
        destinationChain: String(BASE_SEPOLIA),
      });

      expect(btcb.map((route) => route.destinationChain)).toEqual([SEPOLIA]);
      expect(base.map((route) => route.outputAsset?.symbol)).toEqual(['LBTC']);
    });

    it.each([{ sourceChain: 'bitcoin' }, { sourceToken: 'USDT' }])(
      'has no routes for %o',
      async (options) => {
        expect(await createProtocol().getSupportedRoutes(options)).toEqual([]);
      },
    );

    it('reads the production catalog from Bitcoin mainnet', async () => {
      catalog = PROD_CATALOG;

      const routes = await new LombardSdaProtocol(
        createAccount(),
      ).getSupportedRoutes();

      expect(fetchMock).toHaveBeenCalledWith(
        'https://api.lombard.finance/v2/chains',
        expect.anything(),
      );
      expect(routes).toMatchObject([
        { sourceChains: ['bitcoin'], destinationChain: ETHEREUM },
      ]);
    });

    it('fetches the catalogs once per protocol', async () => {
      const protocol = createProtocol();

      await protocol.getSupportedRoutes();
      await protocol.getSupportedRoutes();

      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('reports a failed catalog and fetches it again next time', async () => {
      const protocol = createProtocol();
      fetchMock.mockResolvedValueOnce(
        new Response(JSON.stringify({ chains: catalog.chains }), {
          status: 503,
        }),
      );

      await expect(protocol.getSupportedRoutes()).rejects.toMatchObject({
        constructor: ProviderError,
        reason: ProviderErrorReason.INTERNAL_SERVER_ERROR,
        message: expect.stringContaining('503'),
      });
      await expect(protocol.getSupportedRoutes()).resolves.toHaveLength(3);
    });

    it('skips an asset without a network', async () => {
      catalog = {
        ...STAGE_CATALOG,
        assets: [
          { asset_type: 'lbtc', chain: null, address: LBTC_SEPOLIA },
          ...STAGE_CATALOG.assets,
        ],
      };

      await expect(createProtocol().getSupportedRoutes()).resolves.toHaveLength(
        3,
      );
    });

    it.each([
      ['the request', () => fetchMock.mockRejectedValueOnce(timeoutError())],
      [
        'the body',
        () =>
          fetchMock.mockResolvedValueOnce({
            ok: true,
            status: 200,
            json: () => Promise.reject(timeoutError()),
          } as unknown as Response),
      ],
    ])('reports a timeout on %s as a timeout', async (_, mockTimeout) => {
      mockTimeout();

      await expect(createProtocol().getSupportedRoutes()).rejects.toMatchObject(
        {
          constructor: ProviderError,
          reason: ProviderErrorReason.REQUEST_TIMEOUT,
        },
      );
    });

    it.each([
      ['a body that is not JSON', 'Service Unavailable'],
      ['a body without the list', JSON.stringify({ error: 'unknown' })],
    ])('reports %s as a provider error', async (_, body) => {
      fetchMock.mockResolvedValueOnce(new Response(body, { status: 200 }));

      await expect(createProtocol().getSupportedRoutes()).rejects.toThrow(
        ProviderError,
      );
    });

    it('reports an unreachable API as a network error', async () => {
      fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'));

      await expect(createProtocol().getSupportedRoutes()).rejects.toMatchObject(
        {
          constructor: ProviderError,
          reason: ProviderErrorReason.NETWORK_ERROR,
        },
      );
    });
  });

  describe('createDepositAddress', () => {
    it('signs in with the account and resolves its deposit address', async () => {
      const account = createAccount();

      const [deposit] = await createProtocol(account).createDepositAddress({
        sourceChains: [SIGNET],
        destinationChain: SEPOLIA,
        outputAsset: 'LBTC',
      });

      expect(account.sign).toHaveBeenCalledWith(PAYLOAD);
      expect(verifyWalletSignature).toHaveBeenCalledWith(
        expect.objectContaining({
          address: ACCOUNT_ADDRESS,
          payload: PAYLOAD,
          signature: SIGNATURE,
          chain: 'ethereum_sepolia',
        }),
      );
      expect(resolveDepositBtcAddress).toHaveBeenCalledWith(
        expect.objectContaining({
          address: ACCOUNT_ADDRESS,
          chainId: SEPOLIA,
          token: 'LBTC',
          walletJwt: JWT,
          env: Env.stage,
        }),
      );
      expect(deposit).toMatchObject({
        id: DEPOSIT_ADDRESS,
        address: DEPOSIT_ADDRESS,
        destinationChain: SEPOLIA,
        destinationAddress: ACCOUNT_ADDRESS,
        outputAsset: { symbol: 'LBTC', address: LBTC_SEPOLIA },
        reusable: true,
      });
    });

    it('defaults the output asset to LBTC', async () => {
      await createProtocol().createDepositAddress({
        sourceChains: [SIGNET],
        destinationChain: SEPOLIA,
      });

      expect(resolveDepositBtcAddress).toHaveBeenCalledWith(
        expect.objectContaining({ token: 'LBTC' }),
      );
    });

    it('accepts the account address in another case', async () => {
      await createProtocol().createDepositAddress({
        sourceChains: [SIGNET],
        destinationChain: SEPOLIA,
        destinationAddress: ACCOUNT_ADDRESS.toLowerCase(),
      });

      expect(resolveDepositBtcAddress).toHaveBeenCalledTimes(1);
    });

    it('refuses a destination other than the account', async () => {
      await expect(
        createProtocol().createDepositAddress({
          sourceChains: [SIGNET],
          destinationChain: SEPOLIA,
          destinationAddress: OTHER_ADDRESS,
        }),
      ).rejects.toThrow(ValueError);
      expect(requestWalletChallenge).not.toHaveBeenCalled();
    });

    it.each([
      { sourceChains: ['bitcoin'], destinationChain: SEPOLIA },
      { sourceChains: [SIGNET, 'ethereum'], destinationChain: SEPOLIA },
      { sourceChains: [], destinationChain: SEPOLIA },
      { sourceChains: [SIGNET], destinationChain: AVALANCHE_FUJI },
      { sourceChains: [SIGNET], destinationChain: ETHEREUM },
      {
        sourceChains: [SIGNET],
        destinationChain: BASE_SEPOLIA,
        outputAsset: 'BTC.b',
      },
      {
        sourceChains: [SIGNET],
        destinationChain: SEPOLIA,
        outputAsset: 'USDT',
      },
    ])('refuses an unsupported route %o', async (options) => {
      await expect(
        createProtocol().createDepositAddress(options),
      ).rejects.toMatchObject({
        constructor: SdaError,
        reason: SdaErrorReason.ROUTE_NOT_SUPPORTED,
      });
      expect(requestWalletChallenge).not.toHaveBeenCalled();
    });

    it('refuses a sanctioned destination', async () => {
      vi.mocked(resolveDepositBtcAddress).mockResolvedValue(SANCTIONED_ADDRESS);

      await expect(
        createProtocol().createDepositAddress({
          sourceChains: [SIGNET],
          destinationChain: SEPOLIA,
        }),
      ).rejects.toThrow(ValueError);
    });

    it('refuses a smart-contract account until it can be polled', async () => {
      vi.mocked(verifyWalletSignature).mockResolvedValue({
        kind: 'pending',
        verificationId: 'verification',
      });

      await expect(
        createProtocol().createDepositAddress({
          sourceChains: [SIGNET],
          destinationChain: SEPOLIA,
        }),
      ).rejects.toThrow(AccountRequiredError);
      expect(resolveDepositBtcAddress).not.toHaveBeenCalled();
    });

    it.each([
      ['no account', undefined],
      [
        'a read-only account',
        {
          getAddress: vi.fn(async () => ACCOUNT_ADDRESS),
        } as unknown as IWalletAccount,
      ],
    ])('needs an account that can sign, not %s', async (_, account) => {
      await expect(
        new LombardSdaProtocol(account, {
          env: Env.stage,
        }).createDepositAddress({
          sourceChains: [SIGNET],
          destinationChain: SEPOLIA,
        }),
      ).rejects.toThrow(AccountRequiredError);
    });

    it('shares one sign-in between concurrent calls', async () => {
      const account = createAccount();
      const protocol = createProtocol(account);

      await Promise.all(
        [SEPOLIA, BASE_SEPOLIA].map((destinationChain) =>
          protocol.createDepositAddress({
            sourceChains: [SIGNET],
            destinationChain,
          }),
        ),
      );

      expect(requestWalletChallenge).toHaveBeenCalledTimes(1);
      expect(account.sign).toHaveBeenCalledTimes(1);
      expect(resolveDepositBtcAddress).toHaveBeenCalledTimes(2);
    });

    it('signs in again after a failed sign-in', async () => {
      const account = createAccount();
      const protocol = createProtocol(account);
      const options = { sourceChains: [SIGNET], destinationChain: SEPOLIA };
      vi.mocked(verifyWalletSignature).mockRejectedValueOnce(
        new Error('no challenge for address'),
      );

      await expect(protocol.createDepositAddress(options)).rejects.toThrow(
        ProviderError,
      );
      await protocol.createDepositAddress(options);

      expect(account.sign).toHaveBeenCalledTimes(2);
      expect(resolveDepositBtcAddress).toHaveBeenCalledTimes(1);
    });

    it('signs in once for several addresses', async () => {
      const account = createAccount();
      const protocol = createProtocol(account);

      await protocol.createDepositAddress({
        sourceChains: [SIGNET],
        destinationChain: SEPOLIA,
      });
      await protocol.createDepositAddress({
        sourceChains: [SIGNET],
        destinationChain: SEPOLIA,
        outputAsset: 'BTC.b',
      });

      expect(account.sign).toHaveBeenCalledTimes(1);
      expect(resolveDepositBtcAddress).toHaveBeenCalledTimes(2);
    });

    it('signs in again when the saved token is refused', async () => {
      const account = createAccount();
      const protocol = createProtocol(account);
      const options = { sourceChains: [SIGNET], destinationChain: SEPOLIA };

      await protocol.createDepositAddress(options);
      vi.mocked(resolveDepositBtcAddress).mockRejectedValueOnce(jwtRefusal());

      const [deposit] = await protocol.createDepositAddress(options);

      expect(deposit.address).toBe(DEPOSIT_ADDRESS);
      expect(account.sign).toHaveBeenCalledTimes(2);
      expect(resolveDepositBtcAddress).toHaveBeenCalledTimes(3);
    });

    it('replaces a refused saved token once for concurrent calls', async () => {
      const account = createAccount();
      const protocol = createProtocol(account);
      const options = { sourceChains: [SIGNET], destinationChain: SEPOLIA };

      await protocol.createDepositAddress(options);
      vi.mocked(resolveDepositBtcAddress)
        .mockRejectedValueOnce(jwtRefusal())
        .mockRejectedValueOnce(jwtRefusal())
        .mockRejectedValueOnce(jwtRefusal());

      await Promise.all(
        [1, 2, 3].map(() => protocol.createDepositAddress(options)),
      );

      expect(account.sign).toHaveBeenCalledTimes(2);
    });

    it('drops a refused fresh token without signing in again', async () => {
      const account = createAccount();
      const protocol = createProtocol(account);
      const options = { sourceChains: [SIGNET], destinationChain: SEPOLIA };
      vi.mocked(resolveDepositBtcAddress)
        .mockRejectedValueOnce(jwtRefusal())
        .mockRejectedValueOnce(jwtRefusal());

      const results = await Promise.allSettled(
        [1, 2].map(() => protocol.createDepositAddress(options)),
      );

      expect(results.map((result) => result.status)).toEqual([
        'rejected',
        'rejected',
      ]);
      expect(account.sign).toHaveBeenCalledTimes(1);

      await protocol.createDepositAddress(options);

      expect(account.sign).toHaveBeenCalledTimes(2);
    });

    it('does not retry a freshly issued token', async () => {
      const account = createAccount();
      vi.mocked(resolveDepositBtcAddress).mockRejectedValueOnce(jwtRefusal());

      await expect(
        createProtocol(account).createDepositAddress({
          sourceChains: [SIGNET],
          destinationChain: SEPOLIA,
        }),
      ).rejects.toMatchObject({
        constructor: ProviderError,
        reason: ProviderErrorReason.UNAUTHORIZED,
      });
      expect(account.sign).toHaveBeenCalledTimes(1);
    });

    it('reports an API failure as a provider error', async () => {
      const failure = new Error('asset not supported on chain');
      vi.mocked(requestWalletChallenge).mockRejectedValueOnce(failure);

      await expect(
        createProtocol().createDepositAddress({
          sourceChains: [SIGNET],
          destinationChain: SEPOLIA,
        }),
      ).rejects.toMatchObject({
        constructor: ProviderError,
        reason: ProviderErrorReason.INTERNAL_SERVER_ERROR,
        message: failure.message,
        cause: failure,
      });
    });
  });
});
