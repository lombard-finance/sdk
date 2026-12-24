import {
  AddressKind,
  CHAIN_ID_TO_VIEM_CHAIN_MAP,
  type ChainId,
  type Env,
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
import {
  type IWalletAccount,
  type IWalletAccountReadOnly,
  type TransactionReceipt,
} from '@tetherto/wdk-wallet';
import {
  MaximumFeeExceededError,
  NoSuchElementError,
  ReadOnlyAccountRequiredError,
  SwidgeError,
  SwidgeErrorReason,
  type SwidgeFee,
  type SwidgeOptions,
  SwidgeProtocol,
  type SwidgeProtocolConfig,
  type SwidgeQuote,
  type SwidgeResult,
  type SwidgeStatusResult,
  type SwidgeSupportedChain,
  type SwidgeSupportedToken,
  type SwidgeSupportedTokensOptions,
  type SwidgeTransaction,
  ValueError,
} from '@tetherto/wdk-wallet/protocols';
import {
  decodeFunctionData,
  type DecodeFunctionDataReturnType,
  type Hex,
  parseAbi,
} from 'viem';

import {
  BITCOIN_NAME,
  BTC_DECIMALS,
  callProvider,
  getBitcoinChain,
  getFullAccount,
  NATIVE_BTC,
  parseEnv,
  toOutputScript,
} from './common';

export interface LombardSwidgeProtocolConfig extends SwidgeProtocolConfig {
  /** The EVM chain the account holds LBTC or BTC.b on. */
  chainId: ChainId;
  /** Lombard environment. Defaults to `prod`. */
  env?: Env;
  /** RPC the SDK reads the token contract through. Defaults to the SDK's. */
  rpcUrl?: string;
}

interface EvmTransaction {
  to: string;
  value: bigint;
  data: string;
  // Makes the account refuse the transaction on another chain.
  chainId: number;
  maxFeePerGas?: bigint;
  maxPriorityFeePerGas?: bigint;
}

interface EvmRawReceipt {
  to: string | null;
  from: string;
}

// The EVM account adds the raw receipt to the common one.
type EvmTransactionReceipt = TransactionReceipt & {
  receipt: EvmRawReceipt | null;
};

// The methods of a WDK EVM account this protocol uses beyond the common ones.
interface EvmAccountReadOnly extends IWalletAccountReadOnly {
  getTokenBalance(tokenAddress: string): Promise<bigint>;
  getTransaction(hash: string): Promise<EvmTransactionReceipt>;
}

type RedeemableToken = Token.LBTC | Token.BTCb;

interface SourceToken {
  token: RedeemableToken;
  address: string;
}

interface RedeemPlan {
  source: SourceToken;
  recipient: string;
  /** The output script that pays the recipient. */
  outputScript: string;
  /** Tokens burned, in base units. */
  fromTokenAmount: bigint;
  /** The redeem fee, in base units of the token burned. */
  fee: bigint;
  /** BTC paid out, in satoshis, at the current rate. */
  toTokenAmount: bigint;
}

const EVM_CHAIN_TYPE = 'evm';
const UTXO_CHAIN_TYPE = 'utxo';

const BASIS_POINTS = 10_000n;

// The API quotes the LBTC:BTC rate with 18 decimals, as the contract keeps it.
const RATE_DECIMALS = 18;
const RATE_SCALE = 10n ** BigInt(RATE_DECIMALS);

// BTC.b pays out one BTC per BTC.b.
const ONE_TO_ONE = RATE_SCALE;

// WDK's finality for a transaction replaced before it was mined.
const DROPPED: TransactionReceipt['finality'] = 'dropped';

const TX_HASH_PATTERN = /^0x[0-9a-fA-F]{64}$/;

// What the API's records name as the payout chain of a redeem to BTC.
const BITCOIN_PAYOUT_CHAIN = 'bitcoin';

// The contract pays out only to P2WPKH, P2WSH and P2TR outputs.
const SEGWIT_OUTPUT_SCRIPT =
  /^0x(?:0014[0-9a-f]{40}|0020[0-9a-f]{64}|5120[0-9a-f]{64})$/i;

// Returned to the SDK in place of a hash: the account sends the transaction.
const UNSENT_HASH = '0x';

// The calls that burn tokens for a payout to a script: the second is the
// one LBTC contracts that predate `redeemForBtc` take.
const REDEEM_ABI = parseAbi([
  'function redeemForBtc(bytes scriptPubkey, uint256 amount)',
  'function redeem(bytes scriptPubkey, uint256 amount)',
]);

// The contract takes no minimum payout: the rate and the fee in force when
// the redeem is mined decide it.
const NO_GUARANTEED_PAYOUT = 0n;

const EXACT_IN = 'in';
const EXACT_OUT = 'out';

interface ExactAmount {
  side: typeof EXACT_IN | typeof EXACT_OUT;
  amount: bigint;
}

// `swap` passes both amount keys, one of them undefined.
function parseExactAmount({
  fromTokenAmount,
  toTokenAmount,
}: SwidgeOptions): ExactAmount {
  if (fromTokenAmount !== undefined && toTokenAmount === undefined) {
    return {
      side: EXACT_IN,
      amount: toBaseUnits(fromTokenAmount, 'fromTokenAmount'),
    };
  }

  if (toTokenAmount !== undefined && fromTokenAmount === undefined) {
    return {
      side: EXACT_OUT,
      amount: toBaseUnits(toTokenAmount, 'toTokenAmount'),
    };
  }

  throw new ValueError(
    'Exactly one of fromTokenAmount and toTokenAmount is required',
  );
}

// A zero or negative amount is left to the minimum payout check.
function toBaseUnits(value: number | bigint, name: string): bigint {
  try {
    return BigInt(value);
  } catch (error) {
    throw new ValueError(`${name} must be a whole number: ${value}`, {
      cause: error,
    });
  }
}

// Rounded down: the payout is not promised above what the rate gives.
function toSatoshis(amount: bigint, rate: bigint): bigint {
  return (amount * rate) / RATE_SCALE;
}

// Rounded up, so the amount found pays out at least `satoshis`.
function fromSatoshis(satoshis: bigint, rate: bigint): bigint {
  return (satoshis * RATE_SCALE + rate - 1n) / rate;
}

function findSources(chainId: ChainId, env: Env): SourceToken[] {
  const sources: SourceToken[] = [];
  const lbtc = getTokenAddressForChain(chainId, AddressKind.Token, env);
  const btcb = TOKEN_ADDRESSES[Token.BTCb]?.[env]?.[chainId];

  if (lbtc) {
    sources.push({ token: Token.LBTC, address: lbtc });
  }

  // Avalanche lists BTC.b as a token and an adapter: it redeems through the
  // adapter after a separate approval, which this protocol does not send.
  if (typeof btcb === 'string') {
    sources.push({ token: Token.BTCb, address: btcb });
  }

  return sources;
}

/** Whether the transaction burns the planned amount to pay the recipient. */
function isRedeemOf(transaction: EvmTransaction, plan: RedeemPlan): boolean {
  if (
    transaction.to.toLowerCase() !== plan.source.address.toLowerCase() ||
    transaction.value !== 0n
  ) {
    return false;
  }

  const call = decodeRedeem(transaction.data);

  if (!call) {
    return false;
  }

  const [script, amount] = call.args;

  return (
    script.toLowerCase() === plan.outputScript.toLowerCase() &&
    amount === plan.fromTokenAmount
  );
}

function decodeRedeem(
  data: string,
): DecodeFunctionDataReturnType<typeof REDEEM_ABI> | undefined {
  try {
    return decodeFunctionData({ abi: REDEEM_ABI, data: data as Hex });
  } catch {
    return undefined;
  }
}

// The API files a redeem to BTC as an unstake with no payout chain, or as a
// redeem to Bitcoin. A redeem to another chain is one to BTC.b.
function paysOutInBtc({ toChainId }: Unstake): boolean {
  return toChainId === undefined || toChainId === BITCOIN_PAYOUT_CHAIN;
}

function notARedeem(id: string, address: string): NoSuchElementError {
  return new NoSuchElementError(`${id} is not a redeem to BTC by ${address}`);
}

/**
 * Redeems LBTC or BTC.b on an EVM chain to native BTC.
 *
 * The SDK simulates and encodes the redemption, and the account sends it. The
 * contract burns the tokens at once; the BTC is paid out later, and
 * `getSwidgeStatus` reports the payout. LBTC pays out at the LBTC:BTC rate at
 * the time of the quote, BTC.b one to one. BTC.b on Avalanche is not supported.
 */
export class LombardSwidgeProtocol extends SwidgeProtocol {
  private readonly _env: Env;
  private readonly _chainId: ChainId;
  private readonly _rpcUrl?: string;
  private readonly _sources: SourceToken[];
  private readonly _chainName: string;
  private readonly _nativeToken: string;

  constructor(
    account: IWalletAccount | IWalletAccountReadOnly | undefined,
    config: LombardSwidgeProtocolConfig,
  ) {
    super(account as IWalletAccount, config);

    this._env = parseEnv(config.env);
    this._chainId = config.chainId;
    this._rpcUrl = config.rpcUrl;
    this._sources = findSources(config.chainId, this._env);

    // Only EVM chains have an entry here.
    const chain = CHAIN_ID_TO_VIEM_CHAIN_MAP[config.chainId];

    if (this._sources.length === 0 || !chain) {
      throw new ValueError(
        `No LBTC or BTC.b this protocol can redeem on chain ${config.chainId}`,
      );
    }

    this._chainName = chain.name;
    this._nativeToken = chain.nativeCurrency.symbol;
  }

  async getSupportedChains(): Promise<SwidgeSupportedChain[]> {
    return [
      {
        id: this._chainId,
        name: this._chainName,
        type: EVM_CHAIN_TYPE,
        nativeToken: this._nativeToken,
      },
      {
        id: getBitcoinChain(this._env),
        name: BITCOIN_NAME,
        type: UTXO_CHAIN_TYPE,
        nativeToken: NATIVE_BTC,
      },
    ];
  }

  /**
   * Without options, lists the tokens it redeems and BTC. Any option scopes
   * the answer to the route, which leaves BTC, or nothing for a chain or
   * token it does not use.
   */
  async getSupportedTokens(
    options: SwidgeSupportedTokensOptions = {},
  ): Promise<SwidgeSupportedToken[]> {
    const { fromChain, fromToken, toChain } = options;

    if (
      (fromChain !== undefined && Number(fromChain) !== this._chainId) ||
      (fromToken !== undefined && !this._findSource(fromToken)) ||
      (toChain !== undefined && toChain !== getBitcoinChain(this._env))
    ) {
      return [];
    }

    const isScoped =
      fromChain !== undefined ||
      fromToken !== undefined ||
      toChain !== undefined;

    if (isScoped) {
      return [this._getBtc()];
    }

    return [
      ...this._sources.map((source) => this._getSupportedToken(source)),
      this._getBtc(),
    ];
  }

  async quoteSwidge(options: SwidgeOptions): Promise<SwidgeQuote> {
    const account = this._getReadOnlyAccount('quote a redeem');
    const plan = await this._planRedeem(options);
    const transaction = await this._buildTransaction(account, plan);
    const { fee: networkFee } = await account.quoteSendTransaction(transaction);

    return {
      fromTokenAmount: plan.fromTokenAmount,
      toTokenAmount: plan.toTokenAmount,
      toTokenAmountMin: NO_GUARANTEED_PAYOUT,
      fees: this._getFees(plan, networkFee),
    };
  }

  async swidge(
    options: SwidgeOptions,
    config?: SwidgeProtocolConfig,
  ): Promise<SwidgeResult> {
    const account = getFullAccount(this._account, 'redeem to BTC');
    const plan = await this._planRedeem(options);

    // A key the call leaves undefined keeps the configured limit.
    this._assertFeeLimits(plan, {
      maxNetworkFeeBps:
        config?.maxNetworkFeeBps ?? this._config.maxNetworkFeeBps,
      maxProtocolFeeBps:
        config?.maxProtocolFeeBps ?? this._config.maxProtocolFeeBps,
    });

    const transaction = await this._buildTransaction(
      account as unknown as EvmAccountReadOnly,
      plan,
    );
    const { hash, fee: networkFee } =
      await account.sendTransaction(transaction);

    return {
      id: hash,
      hash,
      fees: this._getFees(plan, networkFee),
      transactions: [this._getSourceTransaction(hash)],
      fromTokenAmount: plan.fromTokenAmount,
      toTokenAmount: plan.toTokenAmount,
    };
  }

  /**
   * `id` is the hash of the redeem transaction. The API lists the redeem
   * once that transaction is mined and indexed, and records the payout.
   */
  async getSwidgeStatus(id: string): Promise<SwidgeStatusResult> {
    if (!TX_HASH_PATTERN.test(id)) {
      throw new ValueError(`Not a transaction hash: ${id}`);
    }

    const account = this._getReadOnlyAccount('read a redeem');
    const address = await account.getAddress();
    const source = this._getSourceTransaction(id);

    const unstakes = await callProvider(() =>
      getUnstakesByAddress({ address, env: this._env }),
    );
    const unstake = unstakes.find(
      (candidate) =>
        paysOutInBtc(candidate) &&
        candidate.txHash.toLowerCase() === id.toLowerCase(),
    );

    if (unstake?.payoutTxStatus === PayoutTxStatus.Completed) {
      const transactions = [source];

      if (unstake.payoutTxHash) {
        transactions.push({
          hash: unstake.payoutTxHash,
          chain: getBitcoinChain(this._env),
          type: 'destination',
        });
      }

      return { status: 'completed', transactions };
    }

    // Awaiting its payout, or held for review when sanctioned, which can
    // still end in a payout.
    if (unstake) {
      return { status: 'pending', transactions: [source] };
    }

    // Not listed yet: in the mempool, mined but not indexed, or not a redeem
    // at all. Throws NoSuchElementError for a hash the chain never saw.
    const transaction = await account.getTransaction(id);
    const { receipt } = transaction;

    // Only a mined transaction says where it went and who sent it. A
    // transfer, an approval and a redeem to BTC.b call the token too.
    if (
      receipt &&
      !(this._isCallBy(receipt, address) && (await this._callsRedeem(id)))
    ) {
      throw notARedeem(id, address);
    }

    if (transaction.finality === DROPPED || transaction.success === false) {
      return { status: 'failed', transactions: [source] };
    }

    return { status: 'pending', transactions: [source] };
  }

  private async _planRedeem(options: SwidgeOptions): Promise<RedeemPlan> {
    const bitcoinChain = getBitcoinChain(this._env);
    const source = this._findSource(options.fromToken);

    if (
      !source ||
      options.toToken !== NATIVE_BTC ||
      options.toChain !== bitcoinChain
    ) {
      const tokens = this._sources.map(({ token }) => token).join(' or ');

      throw new ValueError(
        `Only ${tokens} on chain ${this._chainId} to ${NATIVE_BTC} on ${bitcoinChain} is supported`,
      );
    }

    const exact = parseExactAmount(options);
    const minAmountOut =
      options.minAmountOut === undefined
        ? undefined
        : toBaseUnits(options.minAmountOut, 'minAmountOut');
    const { recipient, outputScript } = await this._parseRecipient(
      options.recipient,
    );

    const { fee, minimum, rate } = await this._readRedeemTerms(source.token);

    // The contract takes the fee from the amount and redeems the rest, which
    // pays out in BTC at the token's rate.
    const afterFee =
      exact.side === EXACT_IN
        ? exact.amount - fee
        : fromSatoshis(exact.amount, rate);
    const fromTokenAmount = afterFee + fee;
    const toTokenAmount = toSatoshis(afterFee, rate);

    if (afterFee < minimum) {
      throw new ValueError(
        `The amount must be at least ${fee + minimum} ${source.token} base units: a fee of ${fee} and ${minimum} to redeem`,
      );
    }

    if (minAmountOut !== undefined && toTokenAmount < minAmountOut) {
      throw new SwidgeError(
        `The payout of ${toTokenAmount} is below the minimum of ${minAmountOut}`,
        { reason: SwidgeErrorReason.COULD_NOT_MET_THRESHOLD },
      );
    }

    return {
      source,
      recipient,
      outputScript,
      fromTokenAmount,
      toTokenAmount,
      fee,
    };
  }

  private async _parseRecipient(
    recipient?: string,
  ): Promise<{ recipient: string; outputScript: string }> {
    if (!recipient) {
      throw new ValueError('A Bitcoin recipient address is required');
    }

    // An over-long input is not echoed back.
    const outputScript = await toOutputScript(recipient, this._env).catch(
      (error: unknown) => {
        throw new ValueError(
          `The recipient is not a Bitcoin address on ${getBitcoinChain(this._env)}`,
          { cause: error },
        );
      },
    );

    if (!SEGWIT_OUTPUT_SCRIPT.test(outputScript)) {
      throw new ValueError(
        `Payouts go to P2WPKH, P2WSH or P2TR addresses only: ${recipient}`,
      );
    }

    return { recipient, outputScript };
  }

  private async _readRedeemTerms(token: RedeemableToken): Promise<{
    fee: bigint;
    minimum: bigint;
    rate: bigint;
  }> {
    const tokenParameters = { token, ...this._getReadParameters() };

    return callProvider(async () => {
      const [feeBtc, minimumBtc, rate] = await Promise.all([
        getRedeemFee(tokenParameters),
        getMinRedeemAmount(tokenParameters),
        this._readRate(token),
      ]);

      return {
        fee: toSatoshiBigInt(feeBtc),
        minimum: toSatoshiBigInt(minimumBtc),
        rate,
      };
    });
  }

  private async _readRate(token: RedeemableToken): Promise<bigint> {
    if (token === Token.BTCb) {
      return ONE_TO_ONE;
    }

    const ratios = await getExchangeRatio({ env: this._env });
    const price = ratios[Token.LBTC]?.BTCTokenRatio;

    if (!price?.isGreaterThan(0)) {
      throw new Error('The API returned no LBTC:BTC rate');
    }

    return BigInt(price.shiftedBy(RATE_DECIMALS).toFixed(0));
  }

  private async _buildTransaction(
    account: EvmAccountReadOnly,
    plan: RedeemPlan,
  ): Promise<EvmTransaction> {
    const { source } = plan;
    const address = await account.getAddress();
    const balance = await account.getTokenBalance(source.address);

    if (balance < plan.fromTokenAmount) {
      throw new SwidgeError(
        `The account holds ${balance} ${source.token}, less than ${plan.fromTokenAmount}`,
        { reason: SwidgeErrorReason.INSUFFICIENT_TOKEN_BALANCE },
      );
    }

    const built: { transaction?: EvmTransaction } = {};

    const signer: SignerAdapter = {
      sign: async (request) => {
        const { maxFeePerGas, maxPriorityFeePerGas } = request;

        // Fee fields are set only where the SDK prices gas itself.
        built.transaction = {
          to: request.to ?? '',
          value: request.value ?? 0n,
          data: request.data ?? '0x',
          chainId: this._chainId,
          ...(maxFeePerGas !== undefined && { maxFeePerGas }),
          ...(maxPriorityFeePerGas !== undefined && { maxPriorityFeePerGas }),
        };

        return UNSENT_HASH;
      },
    };

    return callProvider(async () => {
      await redeemToken({
        signer,
        account: address as `0x${string}`,
        btcAddress: plan.recipient,
        amount: fromSatoshi(plan.fromTokenAmount.toString()).toFixed(),
        tokenIn: source.token,
        ...this._getReadParameters(),
      });

      if (!built.transaction?.to) {
        throw new Error('The SDK built no redeem transaction');
      }

      // The SDK scales the amount by the decimals it reads over RPC, so the
      // call is checked against the plan before the account sends it.
      if (!isRedeemOf(built.transaction, plan)) {
        throw new Error(
          'The SDK built a transaction other than the planned redeem',
        );
      }

      return built.transaction;
    });
  }

  private _assertFeeLimits(
    plan: RedeemPlan,
    config: SwidgeProtocolConfig,
  ): void {
    // The network fee is paid in the chain's native token, so a share of the
    // redeemed amount says nothing about it.
    if (config.maxNetworkFeeBps !== undefined) {
      throw new ValueError(
        'maxNetworkFeeBps is not supported: the network fee is not paid in the redeemed token',
      );
    }

    if (config.maxProtocolFeeBps === undefined) {
      return;
    }

    const maxBps = toBaseUnits(config.maxProtocolFeeBps, 'maxProtocolFeeBps');

    if (plan.fee * BASIS_POINTS > plan.fromTokenAmount * maxBps) {
      throw new MaximumFeeExceededError(
        `The redeem fee of ${plan.fee} exceeds ${maxBps} basis points of ${plan.fromTokenAmount}`,
        {},
      );
    }
  }

  private _getFees(plan: RedeemPlan, networkFee: bigint): SwidgeFee[] {
    return [
      {
        type: 'protocol',
        amount: plan.fee,
        token: plan.source.address,
        chain: this._chainId,
        included: true,
        description: 'Redeem fee, taken from the amount',
      },
      {
        type: 'network',
        amount: networkFee,
        token: this._nativeToken,
        chain: this._chainId,
        included: false,
      },
    ];
  }

  private _getReadOnlyAccount(action: string): EvmAccountReadOnly {
    if (!this._account) {
      throw new ReadOnlyAccountRequiredError(
        `An account is required to ${action}`,
      );
    }

    return this._account as unknown as EvmAccountReadOnly;
  }

  private _getReadParameters() {
    return { chainId: this._chainId, env: this._env, rpcUrl: this._rpcUrl };
  }

  private _getSourceTransaction(hash: string): SwidgeTransaction {
    return { hash, chain: this._chainId, type: 'source' };
  }

  private _findSource(token: string): SourceToken | undefined {
    return this._sources.find(
      ({ address }) => address.toLowerCase() === token.toLowerCase(),
    );
  }

  private _isCallBy(receipt: EvmRawReceipt, address: string): boolean {
    return (
      receipt.to !== null &&
      this._findSource(receipt.to) !== undefined &&
      receipt.from.toLowerCase() === address.toLowerCase()
    );
  }

  // The account's receipt has no input, so it is read from the RPC.
  private async _callsRedeem(hash: string): Promise<boolean> {
    const { input } = await callProvider(() =>
      makePublicClient(this._getReadParameters()).getTransaction({
        hash: hash as Hex,
      }),
    );

    return decodeRedeem(input) !== undefined;
  }

  private _getSupportedToken(source: SourceToken): SwidgeSupportedToken {
    return {
      token: source.address,
      chain: this._chainId,
      symbol: source.token,
      decimals: BTC_DECIMALS,
      address: source.address,
    };
  }

  private _getBtc(): SwidgeSupportedToken {
    return {
      token: NATIVE_BTC,
      chain: getBitcoinChain(this._env),
      symbol: NATIVE_BTC,
      decimals: BTC_DECIMALS,
      name: BITCOIN_NAME,
    };
  }
}
