import {
  AddressKind,
  ChainId,
  Env,
  fromSatoshi,
  getExchangeRatio,
  getMinRedeemAmount,
  getRedeemFee,
  getTokenAddressForChain,
  getUnstakesByAddress,
  makePublicClient,
  PayoutTxStatus,
  redeemToken,
  type SignerAdapter,
  Token,
  TOKEN_ADDRESSES,
  toSatoshiBigInt,
  type Unstake,
} from '@lombard.finance/sdk';
import { getOutputScript } from '@lombard.finance/sdk-common';
import { type IWalletAccount, ProviderErrorReason } from '@tetherto/wdk-wallet';
import {
  AccountRequiredError,
  MaximumFeeExceededError,
  NoSuchElementError,
  ProviderError,
  ReadOnlyAccountRequiredError,
  SwidgeError,
  SwidgeErrorReason,
  type SwidgeOptions,
  ValueError,
} from '@tetherto/wdk-wallet/protocols';
import {
  encodeFunctionData,
  erc20Abi,
  getAddress,
  type Hex,
  parseAbi,
} from 'viem';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  LombardSwidgeProtocol,
  type LombardSwidgeProtocolConfig,
} from '../LombardSwidgeProtocol';

vi.mock('@lombard.finance/sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@lombard.finance/sdk')>()),
  getExchangeRatio: vi.fn(),
  getRedeemFee: vi.fn(),
  getMinRedeemAmount: vi.fn(),
  getUnstakesByAddress: vi.fn(),
  makePublicClient: vi.fn(),
  redeemToken: vi.fn(),
}));

vi.mock('@lombard.finance/sdk-common', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@lombard.finance/sdk-common')>();

  return { ...actual, getOutputScript: vi.fn(actual.getOutputScript) };
});

const ACCOUNT_ADDRESS = '0x00000000000000000000000000000000000000A1';
const OTHER_ADDRESS = '0x00000000000000000000000000000000000000B2';
const LBTC_ETHEREUM = getTokenAddressForChain(
  ChainId.ethereum,
  AddressKind.Token,
  Env.prod,
) as string;
const LBTC_SEPOLIA = getTokenAddressForChain(
  ChainId.sepolia,
  AddressKind.Token,
  Env.stage,
) as string;
const BTCB_ETHEREUM = TOKEN_ADDRESSES[Token.BTCb]?.[Env.prod]?.[
  ChainId.ethereum
] as string;
const LBTC_AVALANCHE = getTokenAddressForChain(
  ChainId.avalanche,
  AddressKind.Token,
  Env.prod,
) as string;
const BTCB_AVALANCHE = (
  TOKEN_ADDRESSES[Token.BTCb]?.[Env.prod]?.[ChainId.avalanche] as {
    token: string;
  }
).token;
// BIP-173 and BIP-86 test vectors, and two addresses the contract refuses.
const MAINNET_ADDRESS = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
const TESTNET_ADDRESS = 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx';
const P2WSH_ADDRESS =
  'bc1qrp33g0q5c5txsp9arysrx4k6zdkfs4nce4xj0gdcccefvpysxf3qccfmv3';
const P2TR_ADDRESS =
  'bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr';
const P2PKH_ADDRESS = '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa';
const P2SH_ADDRESS = '3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy';
// The output script of MAINNET_ADDRESS, and one that pays someone else.
const MAINNET_SCRIPT = '0x0014751e76e8199196d454941c45d1b3a323f1433bd6';
const OTHER_SCRIPT = `0x0014${'00'.repeat(20)}`;
const TX_HASH = `0x${'ab'.repeat(32)}`;
const PAYOUT_HASH = 'cd'.repeat(32);

const REDEEM_ABI = parseAbi([
  'function redeemForBtc(bytes scriptPubkey, uint256 amount)',
  'function redeem(bytes scriptPubkey, uint256 amount)',
]);
// LBTC redeemed for BTC.b on the same chain.
const NATIVE_REDEEM_ABI = parseAbi(['function redeem(uint256 amount)']);
const RPC_URL = 'https://rpc.example.com';

const FEE = 1_000n;
const MINIMUM = 2_000n;
const AMOUNT = 100_000n;
const BALANCE = 500_000n;
const QUOTED_GAS = 21_000_000n;
const SENT_GAS = 20_000_000n;

// BTC per LBTC. A round rate keeps the arithmetic readable.
const RATE = '1.25';
const PAYOUT = ((AMOUNT - FEE) * 5n) / 4n;
const PROD_RATE = '1.006974113587719645';

function redeemCalldata(
  script: string,
  amount: bigint,
  functionName: 'redeemForBtc' | 'redeem' = 'redeemForBtc',
): Hex {
  return encodeFunctionData({
    abi: REDEEM_ABI,
    functionName,
    args: [script as Hex, amount],
  });
}

const SENT_TRANSACTION = {
  to: LBTC_ETHEREUM,
  value: 0n,
  data: redeemCalldata(MAINNET_SCRIPT, AMOUNT),
  chainId: ChainId.ethereum,
};

interface Receipt {
  to: string | null;
  from: string;
}

type ChainTransaction = Awaited<
  ReturnType<IWalletAccount['getTransaction']>
> & { receipt: Receipt | null };

type SignRequest = Parameters<SignerAdapter['sign']>[0];

// Replaces fields of the transaction the mocked SDK builds.
let signOverrides: Partial<SignRequest>;
let chainTransaction: ChainTransaction | Error;
// The input the RPC holds for the transaction.
let chainInput: Hex | Error;

// A mined call from the account to the token.
function redeemReceipt(token = LBTC_ETHEREUM): Receipt {
  return { to: token, from: ACCOUNT_ADDRESS };
}

function tokenAddress(
  token: Token,
  chainId: ChainId,
  env: Env = Env.prod,
): Hex {
  const address =
    token === Token.BTCb
      ? TOKEN_ADDRESSES[Token.BTCb]?.[env]?.[chainId]
      : getTokenAddressForChain(chainId, AddressKind.Token, env);

  return address as Hex;
}

function toBigNumber(value: string) {
  return fromSatoshi(0).plus(value);
}

function mockRate(rate: string) {
  vi.mocked(getExchangeRatio).mockResolvedValue({
    LBTC: {
      tokenBTCRatio: toBigNumber('1').dividedBy(rate),
      BTCTokenRatio: toBigNumber(rate),
    },
  });
}

function minedTransaction(
  overrides: Partial<ChainTransaction> = {},
): ChainTransaction {
  return {
    hash: TX_HASH,
    finality: 'confirmed',
    success: true,
    receipt: redeemReceipt(),
    ...overrides,
  };
}

function createAccount({ full = true, balance = BALANCE } = {}) {
  return {
    getAddress: vi.fn(async () => ACCOUNT_ADDRESS),
    getTokenBalance: vi.fn(async () => balance),
    getTransaction: vi.fn(async () => {
      if (chainTransaction instanceof Error) {
        throw chainTransaction;
      }

      return chainTransaction;
    }),
    quoteSendTransaction: vi.fn(async () => ({ fee: QUOTED_GAS })),
    ...(full && {
      sign: vi.fn(),
      sendTransaction: vi.fn(async () => ({ hash: TX_HASH, fee: SENT_GAS })),
    }),
  };
}

type FakeAccount = ReturnType<typeof createAccount>;

// Pass null for no account: undefined would take the default.
function createProtocol(
  account: FakeAccount | null = createAccount(),
  config: Partial<LombardSwidgeProtocolConfig> = {},
): LombardSwidgeProtocol {
  const walletAccount = account
    ? (account as unknown as IWalletAccount)
    : undefined;

  return new LombardSwidgeProtocol(walletAccount, {
    chainId: ChainId.ethereum,
    ...config,
  });
}

function unstakeOptions(overrides: Partial<SwidgeOptions> = {}): SwidgeOptions {
  return {
    fromToken: LBTC_ETHEREUM,
    toToken: 'BTC',
    toChain: 'bitcoin',
    recipient: MAINNET_ADDRESS,
    fromTokenAmount: AMOUNT,
    ...overrides,
  } as SwidgeOptions;
}

function exactOut(toTokenAmount: bigint): Partial<SwidgeOptions> {
  return {
    fromTokenAmount: undefined,
    toTokenAmount,
  } as Partial<SwidgeOptions>;
}

function unstakeRecord(overrides: Partial<Unstake> = {}): Unstake {
  return {
    txHash: TX_HASH,
    payoutTxStatus: PayoutTxStatus.Pending,
    ...overrides,
  } as Unstake;
}

beforeEach(() => {
  vi.clearAllMocks();
  chainTransaction = minedTransaction();
  chainInput = SENT_TRANSACTION.data;
  signOverrides = {};
  vi.mocked(makePublicClient).mockReturnValue({
    getTransaction: vi.fn(async () => {
      if (chainInput instanceof Error) {
        throw chainInput;
      }

      return { input: chainInput };
    }),
  } as unknown as ReturnType<typeof makePublicClient>);
  mockRate(RATE);
  vi.mocked(getRedeemFee).mockResolvedValue(fromSatoshi(FEE.toString()));
  vi.mocked(getMinRedeemAmount).mockResolvedValue(
    fromSatoshi(MINIMUM.toString()),
  );
  vi.mocked(getUnstakesByAddress).mockResolvedValue([]);
  vi.mocked(redeemToken).mockImplementation(async (parameters) => {
    if (!('signer' in parameters)) {
      throw new Error('Expected the signer flow');
    }

    // Encoded as the SDK does: the amount in base units, paid to the script.
    const { btcAddress, amount, tokenIn, chainId, env } = parameters;
    const script = await getOutputScript(btcAddress as string, env);
    const request: SignRequest = {
      from: ACCOUNT_ADDRESS,
      to: tokenAddress(tokenIn, chainId as ChainId, env),
      data: redeemCalldata(
        script,
        toSatoshiBigInt(toBigNumber(String(amount))),
      ),
      ...signOverrides,
    };

    return parameters.signer.sign(request, async () => '0x');
  });
});

describe('LombardSwidgeProtocol', () => {
  describe('constructor', () => {
    it.each([Env.dev, Env.ibc])(
      'refuses an environment other than prod, stage and testnet: %s',
      (env) => {
        expect(() => createProtocol(null, { env })).toThrow(ValueError);
      },
    );

    it('refuses a chain without LBTC or BTC.b in the environment', () => {
      expect(() => createProtocol(null, { chainId: ChainId.sepolia })).toThrow(
        ValueError,
      );
    });
  });

  describe('getSupportedChains', () => {
    it('lists the EVM chain and Bitcoin', async () => {
      await expect(createProtocol().getSupportedChains()).resolves.toEqual([
        {
          id: ChainId.ethereum,
          name: 'Ethereum',
          type: 'evm',
          nativeToken: 'ETH',
        },
        { id: 'bitcoin', name: 'Bitcoin', type: 'utxo', nativeToken: 'BTC' },
      ]);
    });

    it('pays out on signet outside prod', async () => {
      const protocol = createProtocol(null, {
        chainId: ChainId.sepolia,
        env: Env.stage,
      });

      const [, bitcoin] = await protocol.getSupportedChains();

      expect(bitcoin.id).toBe('bitcoin-signet');
    });
  });

  describe('getSupportedTokens', () => {
    const LBTC = {
      token: LBTC_ETHEREUM,
      chain: ChainId.ethereum,
      symbol: 'LBTC',
      decimals: 8,
      address: LBTC_ETHEREUM,
    };
    const BTCB = {
      token: BTCB_ETHEREUM,
      chain: ChainId.ethereum,
      symbol: 'BTC.b',
      decimals: 8,
      address: BTCB_ETHEREUM,
    };
    const BTC = {
      token: 'BTC',
      chain: 'bitcoin',
      symbol: 'BTC',
      decimals: 8,
      name: 'Bitcoin',
    };

    it('lists LBTC, BTC.b and BTC without options', async () => {
      await expect(createProtocol().getSupportedTokens()).resolves.toEqual([
        LBTC,
        BTCB,
        BTC,
      ]);
    });

    it('leaves BTC.b out on Avalanche', async () => {
      const tokens = await createProtocol(null, {
        chainId: ChainId.avalanche,
      }).getSupportedTokens();

      expect(tokens.map(({ token }) => token)).toEqual([LBTC_AVALANCHE, 'BTC']);
    });

    it.each([
      { fromChain: ChainId.ethereum },
      { fromChain: String(ChainId.ethereum) },
      { fromToken: LBTC_ETHEREUM.toUpperCase().replace('0X', '0x') },
      { fromToken: BTCB_ETHEREUM },
      { toChain: 'bitcoin' },
    ])('scopes the route to BTC: %o', async (options) => {
      await expect(
        createProtocol().getSupportedTokens(options),
      ).resolves.toEqual([BTC]);
    });

    it.each([
      { fromChain: ChainId.base },
      { fromToken: '0x0000000000000000000000000000000000000001' },
      { toChain: 'bitcoin-signet' },
      { fromChain: ChainId.ethereum, toChain: ChainId.base },
    ])('lists nothing off the route: %o', async (options) => {
      await expect(
        createProtocol().getSupportedTokens(options),
      ).resolves.toEqual([]);
    });
  });

  describe('quoteSwidge', () => {
    it('quotes an exact-in unstake from the SDK transaction', async () => {
      const account = createAccount();

      const quote = await createProtocol(account).quoteSwidge(unstakeOptions());

      expect(quote).toEqual({
        fromTokenAmount: AMOUNT,
        toTokenAmount: PAYOUT,
        // The contract takes no minimum, so none is promised.
        toTokenAmountMin: 0n,
        fees: [
          {
            type: 'protocol',
            amount: FEE,
            token: LBTC_ETHEREUM,
            chain: ChainId.ethereum,
            included: true,
            description: 'Redeem fee, taken from the amount',
          },
          {
            type: 'network',
            amount: QUOTED_GAS,
            token: 'ETH',
            chain: ChainId.ethereum,
            included: false,
          },
        ],
      });
      // No tokenOut: the SDK redeems to BTC rather than to another token.
      expect(redeemToken).toHaveBeenCalledWith({
        signer: expect.any(Object),
        account: ACCOUNT_ADDRESS,
        btcAddress: MAINNET_ADDRESS,
        amount: '0.001',
        tokenIn: Token.LBTC,
        chainId: ChainId.ethereum,
        env: Env.prod,
        rpcUrl: undefined,
      });
      expect(account.getTokenBalance).toHaveBeenCalledWith(LBTC_ETHEREUM);
      expect(account.quoteSendTransaction).toHaveBeenCalledWith(
        SENT_TRANSACTION,
      );
      expect(account.sendTransaction).not.toHaveBeenCalled();
    });

    describe('from BTC.b', () => {
      function btcbOptions(
        overrides: Partial<SwidgeOptions> = {},
      ): SwidgeOptions {
        return unstakeOptions({ fromToken: BTCB_ETHEREUM, ...overrides });
      }

      it('pays out one to one after the fee', async () => {
        const account = createAccount();

        const quote = await createProtocol(account).quoteSwidge(btcbOptions());

        expect(quote).toMatchObject({
          fromTokenAmount: AMOUNT,
          toTokenAmount: AMOUNT - FEE,
        });
        expect(quote.fees[0]).toMatchObject({
          type: 'protocol',
          amount: FEE,
          token: BTCB_ETHEREUM,
        });
        expect(getExchangeRatio).not.toHaveBeenCalled();
        expect(account.getTokenBalance).toHaveBeenCalledWith(BTCB_ETHEREUM);
        expect(redeemToken).toHaveBeenCalledWith(
          expect.objectContaining({ tokenIn: Token.BTCb, amount: '0.001' }),
        );
      });

      it('burns the payout and the fee for an exact-out payout', async () => {
        const quote = await createProtocol().quoteSwidge(
          btcbOptions(exactOut(AMOUNT)),
        );

        expect(quote.fromTokenAmount).toBe(AMOUNT + FEE);
        expect(quote.toTokenAmount).toBe(AMOUNT);
      });

      it('reads the BTC.b fee and minimum', async () => {
        await createProtocol().quoteSwidge(btcbOptions());

        const parameters = {
          token: Token.BTCb,
          chainId: ChainId.ethereum,
          env: Env.prod,
          rpcUrl: undefined,
        };
        expect(getRedeemFee).toHaveBeenCalledWith(parameters);
        expect(getMinRedeemAmount).toHaveBeenCalledWith(parameters);
      });

      it('refuses BTC.b on Avalanche', async () => {
        await expect(
          createProtocol(createAccount(), {
            chainId: ChainId.avalanche,
          }).quoteSwidge(btcbOptions({ fromToken: BTCB_AVALANCHE })),
        ).rejects.toThrow(ValueError);
        expect(redeemToken).not.toHaveBeenCalled();
      });

      it('quotes LBTC on Avalanche', async () => {
        await expect(
          createProtocol(createAccount(), {
            chainId: ChainId.avalanche,
          }).quoteSwidge(unstakeOptions({ fromToken: LBTC_AVALANCHE })),
        ).resolves.toMatchObject({ toTokenAmount: PAYOUT });
      });
    });

    it('burns enough LBTC for an exact-out payout', async () => {
      const quote = await createProtocol().quoteSwidge(
        unstakeOptions(exactOut(PAYOUT)),
      );

      expect(quote.fromTokenAmount).toBe(AMOUNT);
      expect(quote.toTokenAmount).toBe(PAYOUT);
      expect(redeemToken).toHaveBeenCalledWith(
        expect.objectContaining({ amount: '0.001' }),
      );
    });

    it('rounds the payout down at an uneven rate', async () => {
      mockRate(PROD_RATE);

      const quote = await createProtocol().quoteSwidge(unstakeOptions());

      // 99000 * 1.006974113587719645 = 99690.43
      expect(quote.toTokenAmount).toBe(99_690n);
    });

    it('rounds the LBTC up for an exact-out payout at an uneven rate', async () => {
      mockRate(PROD_RATE);

      const quote = await createProtocol().quoteSwidge(
        unstakeOptions(exactOut(99_691n)),
      );

      // 99691 / 1.006974113587719645 = 99000.57, so 99001 after the fee.
      expect(quote.fromTokenAmount).toBe(99_001n + FEE);
      expect(quote.toTokenAmount).toBeGreaterThanOrEqual(99_691n);
    });

    it('reads the fee, minimum and rate for the configured chain', async () => {
      await createProtocol(createAccount(), {
        rpcUrl: 'https://rpc.example',
      }).quoteSwidge(unstakeOptions());

      const parameters = {
        token: 'LBTC',
        chainId: ChainId.ethereum,
        env: Env.prod,
        rpcUrl: 'https://rpc.example',
      };
      expect(getRedeemFee).toHaveBeenCalledWith(parameters);
      expect(getMinRedeemAmount).toHaveBeenCalledWith(parameters);
      expect(getExchangeRatio).toHaveBeenCalledWith({ env: Env.prod });
    });

    it('reports a missing rate as a provider error', async () => {
      vi.mocked(getExchangeRatio).mockResolvedValueOnce(
        {} as Awaited<ReturnType<typeof getExchangeRatio>>,
      );

      await expect(
        createProtocol().quoteSwidge(unstakeOptions()),
      ).rejects.toThrow(ProviderError);
    });

    it('reports a zero rate as a provider error', async () => {
      mockRate('0');

      await expect(
        createProtocol().quoteSwidge(unstakeOptions(exactOut(PAYOUT))),
      ).rejects.toThrow(ProviderError);
    });

    it('passes the gas price the SDK sets', async () => {
      signOverrides = { maxFeePerGas: 7n, maxPriorityFeePerGas: 1n };
      const account = createAccount();

      await createProtocol(account).quoteSwidge(unstakeOptions());

      expect(account.quoteSendTransaction).toHaveBeenCalledWith({
        ...SENT_TRANSACTION,
        maxFeePerGas: 7n,
        maxPriorityFeePerGas: 1n,
      });
    });

    it('leaves the gas price to the account otherwise', async () => {
      const account = createAccount();

      await createProtocol(account).quoteSwidge(unstakeOptions());

      const [transaction] = account.quoteSendTransaction.mock
        .calls[0] as unknown as [object];
      expect(Object.keys(transaction)).toEqual([
        'to',
        'value',
        'data',
        'chainId',
      ]);
    });

    it.each<[string, Partial<SwidgeOptions>]>([
      [
        'another source token',
        { fromToken: '0x0000000000000000000000000000000000000001' },
      ],
      ['another destination token', { toToken: 'LBTC' }],
      ['the same chain', { toChain: undefined }],
      ['signet from prod', { toChain: 'bitcoin-signet' }],
    ])('refuses a route to %s', async (_, overrides) => {
      await expect(
        createProtocol().quoteSwidge(unstakeOptions(overrides)),
      ).rejects.toThrow(ValueError);
      expect(getRedeemFee).not.toHaveBeenCalled();
    });

    it.each<[string, Partial<SwidgeOptions>]>([
      ['no amount', { fromTokenAmount: undefined }],
      ['both amounts', { toTokenAmount: AMOUNT } as Partial<SwidgeOptions>],
      ['a fractional amount', { fromTokenAmount: 1.5 }],
      ['a zero amount', { fromTokenAmount: 0n }],
      ['a negative amount', { fromTokenAmount: -1n }],
      ['a negative payout', exactOut(-1n)],
      ['a fractional minimum', { minAmountOut: 0.5 }],
      ['no recipient', { recipient: undefined }],
      ['a testnet recipient on prod', { recipient: TESTNET_ADDRESS }],
      ['a malformed recipient', { recipient: 'bc1notanaddress' }],
      ['a P2PKH recipient', { recipient: P2PKH_ADDRESS }],
      ['a P2SH recipient', { recipient: P2SH_ADDRESS }],
    ])('refuses %s', async (_, overrides) => {
      await expect(
        createProtocol().quoteSwidge(unstakeOptions(overrides)),
      ).rejects.toThrow(ValueError);
      expect(redeemToken).not.toHaveBeenCalled();
    });

    it.each([MAINNET_ADDRESS, P2WSH_ADDRESS, P2TR_ADDRESS])(
      'accepts a segwit recipient: %s',
      async (recipient) => {
        await expect(
          createProtocol().quoteSwidge(unstakeOptions({ recipient })),
        ).resolves.toMatchObject({ toTokenAmount: PAYOUT });
      },
    );

    it('accepts a signet recipient outside prod', async () => {
      const quote = await createProtocol(createAccount(), {
        chainId: ChainId.sepolia,
        env: Env.stage,
      }).quoteSwidge(
        unstakeOptions({
          fromToken: LBTC_SEPOLIA,
          toChain: 'bitcoin-signet',
          recipient: TESTNET_ADDRESS,
        }),
      );

      expect(quote.toTokenAmount).toBe(PAYOUT);
      expect(getExchangeRatio).toHaveBeenCalledWith({ env: Env.stage });
    });

    it('refuses less than the minimum after the fee', async () => {
      await expect(
        createProtocol().quoteSwidge(
          unstakeOptions({ fromTokenAmount: FEE + MINIMUM - 1n }),
        ),
      ).rejects.toThrow(ValueError);
    });

    it('accepts the minimum after the fee', async () => {
      const quote = await createProtocol().quoteSwidge(
        unstakeOptions({ fromTokenAmount: FEE + MINIMUM }),
      );

      expect(quote.toTokenAmount).toBe((MINIMUM * 5n) / 4n);
    });

    it('accepts a payout at minAmountOut', async () => {
      await expect(
        createProtocol().quoteSwidge(unstakeOptions({ minAmountOut: PAYOUT })),
      ).resolves.toMatchObject({ toTokenAmount: PAYOUT });
    });

    it('refuses a payout under minAmountOut', async () => {
      const error = await createProtocol()
        .quoteSwidge(unstakeOptions({ minAmountOut: PAYOUT + 1n }))
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(SwidgeError);
      expect((error as SwidgeError).reason).toBe(
        SwidgeErrorReason.COULD_NOT_MET_THRESHOLD,
      );
    });

    it('refuses more than the account holds before building', async () => {
      const error = await createProtocol(
        createAccount({ balance: AMOUNT - 1n }),
      )
        .quoteSwidge(unstakeOptions())
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(SwidgeError);
      expect((error as SwidgeError).reason).toBe(
        SwidgeErrorReason.INSUFFICIENT_TOKEN_BALANCE,
      );
      expect(redeemToken).not.toHaveBeenCalled();
    });

    it('needs an account', async () => {
      await expect(
        createProtocol(null).quoteSwidge(unstakeOptions()),
      ).rejects.toThrow(ReadOnlyAccountRequiredError);
    });

    it('quotes with a read-only account', async () => {
      await expect(
        createProtocol(createAccount({ full: false })).quoteSwidge(
          unstakeOptions(),
        ),
      ).resolves.toMatchObject({ toTokenAmount: PAYOUT });
    });

    it('reports an SDK failure as a provider error', async () => {
      vi.mocked(redeemToken).mockRejectedValueOnce(
        new Error('simulation reverted'),
      );

      const error = await createProtocol()
        .quoteSwidge(unstakeOptions())
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ProviderError);
      expect((error as ProviderError).reason).toBe(
        ProviderErrorReason.INTERNAL_SERVER_ERROR,
      );
    });

    it('reports an SDK that never signs as a provider error', async () => {
      vi.mocked(redeemToken).mockResolvedValueOnce('0x');

      await expect(
        createProtocol().quoteSwidge(unstakeOptions()),
      ).rejects.toThrow(ProviderError);
    });

    it.each<[string, Partial<SignRequest>]>([
      ['another contract', { to: OTHER_ADDRESS as Hex }],
      ['a value', { value: 1n }],
      // What a token read as 10 decimals instead of 8 would encode.
      [
        'another amount',
        { data: redeemCalldata(MAINNET_SCRIPT, AMOUNT * 100n) },
      ],
      ['another recipient', { data: redeemCalldata(OTHER_SCRIPT, AMOUNT) }],
      [
        'another call',
        {
          data: encodeFunctionData({
            abi: erc20Abi,
            functionName: 'transfer',
            args: [OTHER_ADDRESS.toLowerCase() as Hex, AMOUNT],
          }),
        },
      ],
      ['no call data', { data: undefined }],
    ])('refuses to send an SDK transaction with %s', async (_, override) => {
      signOverrides = override;
      const account = createAccount();

      await expect(
        createProtocol(account).swidge(unstakeOptions()),
      ).rejects.toMatchObject({
        constructor: ProviderError,
        reason: ProviderErrorReason.INTERNAL_SERVER_ERROR,
      });
      expect(account.sendTransaction).not.toHaveBeenCalled();
    });

    it('accepts the call older LBTC contracts take', async () => {
      signOverrides = {
        data: redeemCalldata(MAINNET_SCRIPT, AMOUNT, 'redeem'),
      };

      await expect(
        createProtocol().quoteSwidge(unstakeOptions()),
      ).resolves.toMatchObject({ toTokenAmount: PAYOUT });
    });

    it('accepts a call naming the token in another case', async () => {
      // The table holds this address in lower case.
      signOverrides = { to: getAddress(LBTC_ETHEREUM) };

      await expect(
        createProtocol().quoteSwidge(unstakeOptions()),
      ).resolves.toMatchObject({ toTokenAmount: PAYOUT });
    });

    it('refuses an over-long recipient without parsing it', async () => {
      await expect(
        createProtocol().quoteSwidge(
          unstakeOptions({ recipient: MAINNET_ADDRESS.padEnd(91, 'q') }),
        ),
      ).rejects.toThrow(ValueError);
      expect(getOutputScript).not.toHaveBeenCalled();
    });

    it("keeps the parser's error as the cause", async () => {
      const error = await createProtocol()
        .quoteSwidge(unstakeOptions({ recipient: 'not an address' }))
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ValueError);
      expect((error as ValueError).cause).toBeInstanceOf(Error);
    });

    it('parses a recipient of 90 characters', async () => {
      const recipient = MAINNET_ADDRESS.padEnd(90, 'q');

      await expect(
        createProtocol().quoteSwidge(unstakeOptions({ recipient })),
      ).rejects.toThrow(ValueError);
      expect(getOutputScript).toHaveBeenCalledWith(recipient, Env.prod);
    });
  });

  describe('swidge', () => {
    it('sends the SDK transaction from the account', async () => {
      const account = createAccount();

      const result = await createProtocol(account).swidge(unstakeOptions());

      expect(account.sendTransaction).toHaveBeenCalledWith(SENT_TRANSACTION);
      expect(result).toMatchObject({
        id: TX_HASH,
        hash: TX_HASH,
        transactions: [
          { hash: TX_HASH, chain: ChainId.ethereum, type: 'source' },
        ],
        fromTokenAmount: AMOUNT,
        toTokenAmount: PAYOUT,
      });
      expect(result).not.toHaveProperty('toTokenAmountMin');
      expect(result.fees.map(({ type, amount }) => [type, amount])).toEqual([
        ['protocol', FEE],
        ['network', SENT_GAS],
      ]);
    });

    it('sends a BTC.b redeem within the protocol fee limit', async () => {
      const account = createAccount();

      const result = await createProtocol(account, {
        maxProtocolFeeBps: 100,
      }).swidge(unstakeOptions({ fromToken: BTCB_ETHEREUM }));

      expect(account.sendTransaction).toHaveBeenCalledWith({
        ...SENT_TRANSACTION,
        to: BTCB_ETHEREUM,
      });
      expect(result).toMatchObject({
        fromTokenAmount: AMOUNT,
        toTokenAmount: AMOUNT - FEE,
      });
      expect(result.fees[0]).toMatchObject({ token: BTCB_ETHEREUM });
    });

    it('needs a full account', async () => {
      await expect(
        createProtocol(createAccount({ full: false })).swidge(unstakeOptions()),
      ).rejects.toThrow(AccountRequiredError);
    });

    it('passes an account failure through unchanged', async () => {
      const account = createAccount();
      const rejected = new Error('insufficient funds for gas');
      account.sendTransaction?.mockRejectedValueOnce(rejected);

      await expect(
        createProtocol(account).swidge(unstakeOptions()),
      ).rejects.toBe(rejected);
    });

    // FEE is 100 basis points of AMOUNT.
    it('sends a redeem fee at the protocol fee limit', async () => {
      await expect(
        createProtocol(createAccount(), { maxProtocolFeeBps: 100 }).swidge(
          unstakeOptions(),
        ),
      ).resolves.toMatchObject({ id: TX_HASH });
    });

    it('refuses a redeem fee over the configured limit', async () => {
      const account = createAccount();

      await expect(
        createProtocol(account, { maxProtocolFeeBps: 99 }).swidge(
          unstakeOptions(),
        ),
      ).rejects.toThrow(MaximumFeeExceededError);
      expect(account.sendTransaction).not.toHaveBeenCalled();
    });

    it('lets the call override the configured limit', async () => {
      await expect(
        createProtocol(createAccount(), { maxProtocolFeeBps: 100 }).swidge(
          unstakeOptions(),
          { maxProtocolFeeBps: 99 },
        ),
      ).rejects.toThrow(MaximumFeeExceededError);
    });

    it('keeps the configured limit when the call leaves it undefined', async () => {
      await expect(
        createProtocol(createAccount(), { maxProtocolFeeBps: 99 }).swidge(
          unstakeOptions(),
          { maxProtocolFeeBps: undefined },
        ),
      ).rejects.toThrow(MaximumFeeExceededError);
    });

    it('refuses a fractional protocol fee limit', async () => {
      await expect(
        createProtocol(createAccount(), { maxProtocolFeeBps: 12.5 }).swidge(
          unstakeOptions(),
        ),
      ).rejects.toThrow(ValueError);
    });

    it('refuses a network fee limit it cannot compare', async () => {
      const account = createAccount();

      await expect(
        createProtocol(account).swidge(unstakeOptions(), {
          maxNetworkFeeBps: 50,
        }),
      ).rejects.toThrow(ValueError);
      expect(account.sendTransaction).not.toHaveBeenCalled();
    });
  });

  describe('getSwidgeStatus', () => {
    it('refuses an id that is not a transaction hash', async () => {
      await expect(createProtocol().getSwidgeStatus('0x1234')).rejects.toThrow(
        ValueError,
      );
    });

    it('asks for both unstakes and redeems', async () => {
      await createProtocol().getSwidgeStatus(TX_HASH);

      expect(getUnstakesByAddress).toHaveBeenCalledWith({
        address: ACCOUNT_ADDRESS,
        env: Env.prod,
      });
    });

    it('reports a paid unstake with its payout', async () => {
      vi.mocked(getUnstakesByAddress).mockResolvedValueOnce([
        unstakeRecord({ txHash: `0x${'00'.repeat(32)}` }),
        unstakeRecord({
          txHash: TX_HASH.toUpperCase().replace('0X', '0x'),
          payoutTxStatus: PayoutTxStatus.Completed,
          payoutTxHash: PAYOUT_HASH,
        }),
      ]);

      await expect(createProtocol().getSwidgeStatus(TX_HASH)).resolves.toEqual({
        status: 'completed',
        transactions: [
          { hash: TX_HASH, chain: ChainId.ethereum, type: 'source' },
          { hash: PAYOUT_HASH, chain: 'bitcoin', type: 'destination' },
        ],
      });
    });

    it('reports a listed unstake awaiting its payout as pending', async () => {
      const account = createAccount();
      vi.mocked(getUnstakesByAddress).mockResolvedValueOnce([unstakeRecord()]);

      await expect(
        createProtocol(account).getSwidgeStatus(TX_HASH),
      ).resolves.toMatchObject({ status: 'pending' });
      expect(account.getTransaction).not.toHaveBeenCalled();
    });

    it('reports a paid redeem the API files as one to Bitcoin', async () => {
      vi.mocked(getUnstakesByAddress).mockResolvedValueOnce([
        unstakeRecord({
          isNative: true,
          toChainId: 'bitcoin',
          payoutTxStatus: PayoutTxStatus.Completed,
          payoutTxHash: PAYOUT_HASH,
        }),
      ]);

      await expect(
        createProtocol().getSwidgeStatus(TX_HASH),
      ).resolves.toMatchObject({ status: 'completed' });
    });

    it('reads a listed redeem to BTC.b from the chain', async () => {
      vi.mocked(getUnstakesByAddress).mockResolvedValueOnce([
        unstakeRecord({
          isNative: true,
          toChainId: ChainId.ethereum,
          payoutTxStatus: PayoutTxStatus.Completed,
          payoutTxHash: PAYOUT_HASH,
        }),
      ]);
      chainInput = encodeFunctionData({
        abi: NATIVE_REDEEM_ABI,
        args: [AMOUNT],
      });

      await expect(createProtocol().getSwidgeStatus(TX_HASH)).rejects.toThrow(
        NoSuchElementError,
      );
    });

    it('reports a sanctioned unstake held for review as pending', async () => {
      vi.mocked(getUnstakesByAddress).mockResolvedValueOnce([
        unstakeRecord({ sanctioned: true }),
      ]);

      await expect(
        createProtocol().getSwidgeStatus(TX_HASH),
      ).resolves.toMatchObject({ status: 'pending' });
    });

    it.each<[string, ChainTransaction, string]>([
      [
        'in the mempool',
        minedTransaction({
          finality: 'pending',
          success: undefined,
          receipt: null,
        }),
        'pending',
      ],
      ['mined and not indexed yet', minedTransaction(), 'pending'],
      [
        'a BTC.b redeem mined and not indexed yet',
        minedTransaction({ receipt: redeemReceipt(BTCB_ETHEREUM) }),
        'pending',
      ],
      ['reverted', minedTransaction({ success: false }), 'failed'],
      [
        'replaced before it was mined',
        minedTransaction({
          finality: 'dropped',
          success: undefined,
          receipt: null,
        }),
        'failed',
      ],
    ])(
      'reads an unlisted unstake from the chain: %s',
      async (_, found, status) => {
        chainTransaction = found;

        await expect(
          createProtocol().getSwidgeStatus(TX_HASH),
        ).resolves.toMatchObject({ status });
      },
    );

    it.each<[string, Receipt]>([
      ['to another contract', { ...redeemReceipt(), to: OTHER_ADDRESS }],
      ['from another account', { ...redeemReceipt(), from: OTHER_ADDRESS }],
      ['creating a contract', { ...redeemReceipt(), to: null }],
    ])(
      'refuses a mined transaction that is not an unstake: %s',
      async (_, receipt) => {
        chainTransaction = minedTransaction({ receipt });

        await expect(createProtocol().getSwidgeStatus(TX_HASH)).rejects.toThrow(
          NoSuchElementError,
        );
      },
    );

    it.each<[string, Hex]>([
      [
        'a transfer',
        encodeFunctionData({
          abi: erc20Abi,
          functionName: 'transfer',
          args: [OTHER_ADDRESS.toLowerCase() as Hex, AMOUNT],
        }),
      ],
      [
        'an approval',
        encodeFunctionData({
          abi: erc20Abi,
          functionName: 'approve',
          args: [OTHER_ADDRESS.toLowerCase() as Hex, AMOUNT],
        }),
      ],
      [
        'a redeem to BTC.b',
        encodeFunctionData({ abi: NATIVE_REDEEM_ABI, args: [AMOUNT] }),
      ],
      ['no call data', '0x'],
    ])(
      'refuses a mined call to the token that is not an unstake: %s',
      async (_, input) => {
        chainInput = input;

        await expect(createProtocol().getSwidgeStatus(TX_HASH)).rejects.toThrow(
          NoSuchElementError,
        );
      },
    );

    it('reads a redeem the older LBTC contracts take as an unstake', async () => {
      chainInput = redeemCalldata(MAINNET_SCRIPT, AMOUNT, 'redeem');

      await expect(
        createProtocol().getSwidgeStatus(TX_HASH),
      ).resolves.toMatchObject({ status: 'pending' });
    });

    it.each<[string, Receipt]>([
      ['a transfer', redeemReceipt()],
      ['to another contract', { ...redeemReceipt(), to: OTHER_ADDRESS }],
    ])(
      'refuses a reverted transaction that is not an unstake: %s',
      async (_, receipt) => {
        chainTransaction = minedTransaction({ success: false, receipt });
        chainInput = encodeFunctionData({
          abi: erc20Abi,
          functionName: 'transfer',
          args: [OTHER_ADDRESS.toLowerCase() as Hex, AMOUNT],
        });

        await expect(createProtocol().getSwidgeStatus(TX_HASH)).rejects.toThrow(
          NoSuchElementError,
        );
      },
    );

    it('reads the input through the configured RPC', async () => {
      await createProtocol(createAccount(), {
        rpcUrl: RPC_URL,
      }).getSwidgeStatus(TX_HASH);

      expect(makePublicClient).toHaveBeenCalledWith({
        chainId: ChainId.ethereum,
        env: Env.prod,
        rpcUrl: RPC_URL,
      });
    });

    it('reports an RPC failure reading the input as a provider error', async () => {
      chainInput = new Error('rate limited');

      await expect(createProtocol().getSwidgeStatus(TX_HASH)).rejects.toThrow(
        ProviderError,
      );
    });

    it('passes on a hash the chain never saw', async () => {
      chainTransaction = new NoSuchElementError(`No transaction found`);

      await expect(createProtocol().getSwidgeStatus(TX_HASH)).rejects.toBe(
        chainTransaction,
      );
    });

    it('needs an account', async () => {
      await expect(
        createProtocol(null).getSwidgeStatus(TX_HASH),
      ).rejects.toThrow(ReadOnlyAccountRequiredError);
    });

    it('reports an API failure as a provider error', async () => {
      vi.mocked(getUnstakesByAddress).mockRejectedValueOnce(new Error('502'));

      await expect(createProtocol().getSwidgeStatus(TX_HASH)).rejects.toThrow(
        ProviderError,
      );
    });
  });
});
