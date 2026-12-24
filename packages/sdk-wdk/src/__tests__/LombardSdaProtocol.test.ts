import {
  Env,
  type IDepositBtcAddressMetadata,
  type IResolveDepositBtcAddressParams,
  requestWalletChallenge,
  resolveDepositBtcAddressWithMetadata,
  SANCTIONED_ADDRESS,
  Token,
  TOKEN_ADDRESSES,
  verifyWalletSignature,
} from '@lombard.finance/sdk';
import { UnauthorizedWalletJwtError } from '@lombard.finance/sdk/strategies';
import {
  getOutputScript,
  type WalletChallengeResponse,
} from '@lombard.finance/sdk-common';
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
  resolveDepositBtcAddressWithMetadata: vi.fn(),
}));

vi.mock('@lombard.finance/sdk-common', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@lombard.finance/sdk-common')>();

  return { ...actual, getOutputScript: vi.fn(actual.getOutputScript) };
});

const ACCOUNT_ADDRESS = '0x00000000000000000000000000000000000000A1';
const OTHER_ADDRESS = '0x00000000000000000000000000000000000000B2';
const ETHEREUM = 1;
const SEPOLIA = 11155111;
const BASE_SEPOLIA = 84532;
const AVALANCHE = 43114;
const AVALANCHE_FUJI = 43113;
const SIGNET = 'bitcoin-signet';
const NONCE = 'a9943692abb0162f434b8c54b2c45b25';
const SIGNATURE = '0xsignature';
const JWT = 'wallet.jwt';
// BIP-173 test vectors.
const DEPOSIT_ADDRESS = 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx';
const MAINNET_P2WPKH = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
const SIGNET_P2WSH =
  'tb1qrp33g0q5c5txsp9arysrx4k6zdkfs4nce4xj0gdcccefvpysxf3q0sl5k7';
const LBTC_SEPOLIA = TOKEN_ADDRESSES[Token.LBTC]?.[Env.stage]?.[
  SEPOLIA
] as string;
const BTCB_SEPOLIA = TOKEN_ADDRESSES[Token.BTCb]?.[Env.stage]?.[
  SEPOLIA
] as string;
const LBTC_BASE_SEPOLIA = TOKEN_ADDRESSES[Token.LBTC]?.[Env.stage]?.[
  BASE_SEPOLIA
] as string;
const LBTC_ETHEREUM = TOKEN_ADDRESSES[Token.LBTC]?.[Env.prod]?.[
  ETHEREUM
] as string;
const BTCB_AVALANCHE = TOKEN_ADDRESSES[Token.BTCb]?.[Env.prod]?.[AVALANCHE] as {
  token: string;
  adapter: string;
};
const CATALOG_ADDRESS = '0x00000000000000000000000000000000000000c1';
const FUTURE = '2030-01-01T00:00:00Z';

function signInPayload(account: string, nonce = NONCE): string {
  return `I have read and accept the Terms of Service on 2026-12-24T10:25:28Z. Account ${account.toLowerCase()}. Nonce: ${nonce}`;
}

const PAYLOAD = signInPayload(ACCOUNT_ADDRESS);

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

function challengeFor(address: string): WalletChallengeResponse {
  return { nonce: NONCE, payload: signInPayload(address), expiresAt: FUTURE };
}

const ASSET_TYPE_BY_TOKEN: Record<string, string> = {
  [Token.LBTC]: 'lbtc',
  [Token.BTCb]: 'btcb',
};

const NETWORK_BY_CHAIN: Record<number, string> = {
  [ETHEREUM]: 'ethereum',
  [SEPOLIA]: 'ethereum_sepolia',
  [BASE_SEPOLIA]: 'base_sepolia',
  [AVALANCHE]: 'avalanche',
};

// What the gateway binds a deposit address to: the account, network and
// contract asked for.
function boundTo({
  address,
  chainId,
  token = Token.LBTC,
}: IResolveDepositBtcAddressParams): IDepositBtcAddressMetadata {
  const network = NETWORK_BY_CHAIN[Number(chainId)];
  const asset = catalog.assets.find(
    (candidate) =>
      candidate.asset_type === ASSET_TYPE_BY_TOKEN[token] &&
      candidate.chain === network,
  );

  return {
    destinationChain: network,
    destinationAddress: address.toLowerCase(),
    destinationAssetAddress: asset?.address.toLowerCase(),
  };
}

function resolvesTo(address: string) {
  vi.mocked(resolveDepositBtcAddressWithMetadata).mockImplementation(
    async (parameters) => ({ address, metadata: boundTo(parameters) }),
  );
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
    vi.mocked(requestWalletChallenge).mockImplementation(async ({ address }) =>
      challengeFor(address),
    );
    vi.mocked(verifyWalletSignature).mockResolvedValue({
      kind: 'complete',
      jwt: JWT,
      expiresAt: FUTURE,
    });
    resolvesTo(DEPOSIT_ADDRESS);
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

    it("names the token from the SDK's table over the catalog", async () => {
      catalog = {
        ...STAGE_CATALOG,
        assets: [
          {
            asset_type: 'lbtc',
            chain: 'ethereum_sepolia',
            address: CATALOG_ADDRESS,
          },
        ],
      };

      const [route] = await createProtocol().getSupportedRoutes();

      expect(route.outputAsset?.address).toBe(LBTC_SEPOLIA);
    });

    it('names BTC.b on Avalanche by its token, not its adapter', async () => {
      catalog = {
        chains: [
          { chain_id: String(AVALANCHE), name: 'avalanche', ecosystem: 'evm' },
        ],
        assets: [
          {
            asset_type: 'btcb',
            chain: 'avalanche',
            address: BTCB_AVALANCHE.adapter,
          },
        ],
      };

      const [route] = await new LombardSdaProtocol(
        createAccount(),
      ).getSupportedRoutes();

      expect(route.outputAsset?.address).toBe(BTCB_AVALANCHE.token);
    });

    it('takes the catalog address where the table has none', async () => {
      catalog = {
        ...STAGE_CATALOG,
        assets: [
          {
            asset_type: 'btcb',
            chain: 'base_sepolia',
            address: CATALOG_ADDRESS,
          },
        ],
      };

      const routes = await createProtocol().getSupportedRoutes();

      expect(routes).toMatchObject([
        {
          destinationChain: BASE_SEPOLIA,
          outputAsset: { symbol: 'BTC.b', address: CATALOG_ADDRESS },
        },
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
      expect(resolveDepositBtcAddressWithMetadata).toHaveBeenCalledWith(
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

      expect(resolveDepositBtcAddressWithMetadata).toHaveBeenCalledWith(
        expect.objectContaining({ token: 'LBTC' }),
      );
    });

    it('accepts the account address in another case', async () => {
      await createProtocol().createDepositAddress({
        sourceChains: [SIGNET],
        destinationChain: SEPOLIA,
        destinationAddress: ACCOUNT_ADDRESS.toLowerCase(),
      });

      expect(resolveDepositBtcAddressWithMetadata).toHaveBeenCalledTimes(1);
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
      vi.mocked(resolveDepositBtcAddressWithMetadata).mockResolvedValue({
        address: SANCTIONED_ADDRESS,
      });

      await expect(
        createProtocol().createDepositAddress({
          sourceChains: [SIGNET],
          destinationChain: SEPOLIA,
        }),
      ).rejects.toThrow(ValueError);
    });

    it.each<[string, string]>([
      ['a mainnet address on signet', MAINNET_P2WPKH],
      ['a P2WSH address', SIGNET_P2WSH],
      ['text', 'not an address'],
    ])('refuses %s as the deposit address', async (_, address) => {
      resolvesTo(address);

      await expect(
        createProtocol().createDepositAddress({
          sourceChains: [SIGNET],
          destinationChain: SEPOLIA,
        }),
      ).rejects.toMatchObject({
        constructor: ProviderError,
        reason: ProviderErrorReason.INTERNAL_SERVER_ERROR,
      });
    });

    it.each<[string, Partial<IDepositBtcAddressMetadata> | undefined]>([
      ['another account', { destinationAddress: OTHER_ADDRESS.toLowerCase() }],
      ['another network', { destinationChain: 'base_sepolia' }],
      ['another contract', { destinationAssetAddress: CATALOG_ADDRESS }],
      ['nothing the answer names', undefined],
    ])('refuses a deposit address bound to %s', async (_, override) => {
      vi.mocked(resolveDepositBtcAddressWithMetadata).mockImplementationOnce(
        async (parameters) => ({
          address: DEPOSIT_ADDRESS,
          metadata: override && { ...boundTo(parameters), ...override },
        }),
      );

      await expect(
        createProtocol().createDepositAddress({
          sourceChains: [SIGNET],
          destinationChain: SEPOLIA,
        }),
      ).rejects.toMatchObject({
        constructor: ProviderError,
        reason: ProviderErrorReason.INTERNAL_SERVER_ERROR,
      });
    });

    it('accepts BTC.b on Avalanche bound to the adapter the API names', async () => {
      catalog = {
        chains: [
          { chain_id: String(AVALANCHE), name: 'avalanche', ecosystem: 'evm' },
        ],
        assets: [
          {
            asset_type: 'btcb',
            chain: 'avalanche',
            address: BTCB_AVALANCHE.adapter,
          },
        ],
      };
      resolvesTo(MAINNET_P2WPKH);

      const [deposit] = await new LombardSdaProtocol(
        createAccount(),
      ).createDepositAddress({
        sourceChains: ['bitcoin'],
        destinationChain: AVALANCHE,
        outputAsset: 'BTC.b',
      });

      expect(deposit).toMatchObject({
        address: MAINNET_P2WPKH,
        outputAsset: { address: BTCB_AVALANCHE.token },
      });
    });

    it("keeps the parser's error as the cause", async () => {
      resolvesTo('not an address');

      await expect(
        createProtocol().createDepositAddress({
          sourceChains: [SIGNET],
          destinationChain: SEPOLIA,
        }),
      ).rejects.toMatchObject({
        constructor: ProviderError,
        cause: expect.any(Error),
      });
    });

    it('refuses an over-long deposit address without parsing it', async () => {
      resolvesTo(DEPOSIT_ADDRESS.padEnd(91, 'q'));

      await expect(
        createProtocol().createDepositAddress({
          sourceChains: [SIGNET],
          destinationChain: SEPOLIA,
        }),
      ).rejects.toThrow(ProviderError);
      expect(getOutputScript).not.toHaveBeenCalled();
    });

    it.each<[string, Partial<WalletChallengeResponse>]>([
      ['another text', { payload: 'Sign in to Lombard' }],
      [
        'a message for another account',
        { payload: signInPayload(OTHER_ADDRESS) },
      ],
      [
        'a message with another nonce',
        { payload: signInPayload(ACCOUNT_ADDRESS, 'ff'.repeat(16)) },
      ],
      ['text before the message', { payload: `Approve this.\n${PAYLOAD}` }],
      ['text after the message', { payload: `${PAYLOAD}\nand more` }],
      [
        'a nonce that is not hex',
        {
          nonce: 'Approve',
          payload: signInPayload(ACCOUNT_ADDRESS, 'Approve'),
        },
      ],
      [
        'a message issued at no time',
        { payload: PAYLOAD.replace('2026-12-24T10:25:28Z', 'once') },
      ],
    ])('does not sign %s', async (_, override) => {
      const account = createAccount();
      vi.mocked(requestWalletChallenge).mockResolvedValueOnce({
        ...challengeFor(ACCOUNT_ADDRESS),
        ...override,
      });

      await expect(
        createProtocol(account).createDepositAddress({
          sourceChains: [SIGNET],
          destinationChain: SEPOLIA,
        }),
      ).rejects.toMatchObject({
        constructor: ProviderError,
        reason: ProviderErrorReason.INTERNAL_SERVER_ERROR,
      });
      expect(account.sign).not.toHaveBeenCalled();
    });

    it('leaves the expiry to the API', async () => {
      const account = createAccount();
      vi.mocked(requestWalletChallenge).mockResolvedValueOnce({
        ...challengeFor(ACCOUNT_ADDRESS),
        expiresAt: '2020-01-01T00:00:00Z',
      });

      await createProtocol(account).createDepositAddress({
        sourceChains: [SIGNET],
        destinationChain: SEPOLIA,
      });

      expect(account.sign).toHaveBeenCalledWith(PAYLOAD);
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
      expect(resolveDepositBtcAddressWithMetadata).not.toHaveBeenCalled();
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
      expect(resolveDepositBtcAddressWithMetadata).toHaveBeenCalledTimes(2);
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
      expect(resolveDepositBtcAddressWithMetadata).toHaveBeenCalledTimes(1);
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
      expect(resolveDepositBtcAddressWithMetadata).toHaveBeenCalledTimes(2);
    });

    it('signs in again when the saved token is refused', async () => {
      const account = createAccount();
      const protocol = createProtocol(account);
      const options = { sourceChains: [SIGNET], destinationChain: SEPOLIA };

      await protocol.createDepositAddress(options);
      vi.mocked(resolveDepositBtcAddressWithMetadata).mockRejectedValueOnce(
        jwtRefusal(),
      );

      const [deposit] = await protocol.createDepositAddress(options);

      expect(deposit.address).toBe(DEPOSIT_ADDRESS);
      expect(account.sign).toHaveBeenCalledTimes(2);
      expect(resolveDepositBtcAddressWithMetadata).toHaveBeenCalledTimes(3);
    });

    it('replaces a refused saved token once for concurrent calls', async () => {
      const account = createAccount();
      const protocol = createProtocol(account);
      const options = { sourceChains: [SIGNET], destinationChain: SEPOLIA };

      await protocol.createDepositAddress(options);
      vi.mocked(resolveDepositBtcAddressWithMetadata)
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
      vi.mocked(resolveDepositBtcAddressWithMetadata)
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
      vi.mocked(resolveDepositBtcAddressWithMetadata).mockRejectedValueOnce(
        jwtRefusal(),
      );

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
