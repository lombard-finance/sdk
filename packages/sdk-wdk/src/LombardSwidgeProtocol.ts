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
  PayoutTxStatus,
  type SignerAdapter,
  Token,
  toSatoshiBigInt,
  unstakeLBTC,
} from '@lombard.finance/sdk';
import { getOutputScript } from '@lombard.finance/sdk-common';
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
  BITCOIN_NAME,
  BTC_DECIMALS,
  callProvider,
  getBitcoinChain,
  getFullAccount,
  NATIVE_BTC,
  parseEnv,
} from './common';

export interface LombardSwidgeProtocolConfig extends SwidgeProtocolConfig {
  /** The EVM chain the account holds LBTC on. */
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

// The EVM account adds the raw receipt to the common one.
type EvmTransactionReceipt = TransactionReceipt & {
  receipt: { to: string | null; from: string } | null;
};

// The methods of a WDK EVM account this protocol uses beyond the common ones.
interface EvmAccountReadOnly extends IWalletAccountReadOnly {
  getTokenBalance(tokenAddress: string): Promise<bigint>;
  getTransaction(hash: string): Promise<EvmTransactionReceipt>;
}

interface UnstakePlan {
  recipient: string;
  /** LBTC burned, in base units. */
  fromTokenAmount: bigint;
  /** The redeem fee, in LBTC base units. */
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

// WDK's finality for a transaction replaced before it was mined.
const DROPPED: TransactionReceipt['finality'] = 'dropped';

const TX_HASH_PATTERN = /^0x[0-9a-fA-F]{64}$/;

// The contract pays out only to P2WPKH, P2WSH and P2TR outputs.
const SEGWIT_OUTPUT_SCRIPT =
  /^0x(?:0014[0-9a-f]{40}|0020[0-9a-f]{64}|5120[0-9a-f]{64})$/i;

// Returned to the SDK in place of a hash: the account sends the transaction.
const UNSENT_HASH = '0x';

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
function toSatoshis(lbtc: bigint, rate: bigint): bigint {
  return (lbtc * rate) / RATE_SCALE;
}

// Rounded up, so the LBTC found pays out at least `satoshis`.
function toLbtc(satoshis: bigint, rate: bigint): bigint {
  return (satoshis * RATE_SCALE + rate - 1n) / rate;
}

/**
 * Unstakes LBTC on an EVM chain to native BTC.
 *
 * The SDK simulates and encodes the redemption, and the account sends it. The
 * contract burns the LBTC at once; the BTC is paid out later, and
 * `getSwidgeStatus` reports the payout. Quoted payouts use the LBTC:BTC rate
 * at the time of the quote.
 */
export class LombardSwidgeProtocol extends SwidgeProtocol {
  private readonly _env: Env;
  private readonly _chainId: ChainId;
  private readonly _rpcUrl?: string;
  private readonly _lbtcAddress: string;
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

    const lbtcAddress = getTokenAddressForChain(
      config.chainId,
      AddressKind.Token,
      this._env,
    );
    // Only EVM chains have an entry here.
    const chain = CHAIN_ID_TO_VIEM_CHAIN_MAP[config.chainId];

    if (!lbtcAddress || !chain) {
      throw new ValueError(`LBTC is not on chain ${config.chainId}`);
    }

    this._lbtcAddress = lbtcAddress;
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
   * Without options, lists LBTC and BTC. Any option scopes the answer to the
   * route, which leaves BTC, or nothing for a chain or token it does not use.
   */
  async getSupportedTokens(
    options: SwidgeSupportedTokensOptions = {},
  ): Promise<SwidgeSupportedToken[]> {
    const { fromChain, fromToken, toChain } = options;

    if (
      (fromChain !== undefined && Number(fromChain) !== this._chainId) ||
      (fromToken !== undefined && !this._isLbtc(fromToken)) ||
      (toChain !== undefined && toChain !== getBitcoinChain(this._env))
    ) {
      return [];
    }

    const isScoped =
      fromChain !== undefined ||
      fromToken !== undefined ||
      toChain !== undefined;

    return isScoped ? [this._getBtc()] : [this._getLbtc(), this._getBtc()];
  }

  async quoteSwidge(options: SwidgeOptions): Promise<SwidgeQuote> {
    const account = this._getReadOnlyAccount('quote an unstake');
    const plan = await this._planUnstake(options);
    const transaction = await this._buildTransaction(account, plan);
    const { fee: networkFee } = await account.quoteSendTransaction(transaction);

    return {
      fromTokenAmount: plan.fromTokenAmount,
      toTokenAmount: plan.toTokenAmount,
      toTokenAmountMin: plan.toTokenAmount,
      fees: this._getFees(plan, networkFee),
    };
  }

  async swidge(
    options: SwidgeOptions,
    config?: SwidgeProtocolConfig,
  ): Promise<SwidgeResult> {
    const account = getFullAccount(this._account, 'unstake LBTC');
    const plan = await this._planUnstake(options);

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
      toTokenAmountMin: plan.toTokenAmount,
    };
  }

  /**
   * `id` is the hash of the unstake transaction. The API lists the unstake
   * once that transaction is mined and indexed, and records the payout.
   */
  async getSwidgeStatus(id: string): Promise<SwidgeStatusResult> {
    if (!TX_HASH_PATTERN.test(id)) {
      throw new ValueError(`Not a transaction hash: ${id}`);
    }

    const account = this._getReadOnlyAccount('read an unstake');
    const address = await account.getAddress();
    const source = this._getSourceTransaction(id);

    const unstakes = await callProvider(() =>
      getUnstakesByAddress({ address, env: this._env }),
    );
    const unstake = unstakes.find(
      (candidate) => candidate.txHash.toLowerCase() === id.toLowerCase(),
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

    // A sanctioned unstake is held: its payout is never sent.
    if (unstake?.sanctioned) {
      return { status: 'failed', transactions: [source] };
    }

    if (unstake) {
      return { status: 'pending', transactions: [source] };
    }

    // Not listed yet: in the mempool, mined but not indexed, or not an
    // unstake at all. Throws NoSuchElementError for a hash the chain never saw.
    const transaction = await account.getTransaction(id);
    const { receipt } = transaction;

    // Only a mined transaction says where it went and who sent it.
    if (receipt && !this._isUnstakeBy(receipt, address)) {
      throw new NoSuchElementError(
        `${id} is not an LBTC unstake by ${address}`,
      );
    }

    if (transaction.finality === DROPPED || transaction.success === false) {
      return { status: 'failed', transactions: [source] };
    }

    return { status: 'pending', transactions: [source] };
  }

  private async _planUnstake(options: SwidgeOptions): Promise<UnstakePlan> {
    const bitcoinChain = getBitcoinChain(this._env);

    if (
      !this._isLbtc(options.fromToken) ||
      options.toToken !== NATIVE_BTC ||
      options.toChain !== bitcoinChain
    ) {
      throw new ValueError(
        `Only LBTC on chain ${this._chainId} to ${NATIVE_BTC} on ${bitcoinChain} is supported`,
      );
    }

    const exact = parseExactAmount(options);
    const minAmountOut =
      options.minAmountOut === undefined
        ? undefined
        : toBaseUnits(options.minAmountOut, 'minAmountOut');
    const recipient = await this._parseRecipient(options.recipient);

    const { fee, minimum, rate } = await this._readRedeemTerms();

    // The contract takes the fee from the LBTC and redeems the rest, which
    // pays out in BTC at the LBTC:BTC rate.
    const afterFee =
      exact.side === EXACT_IN ? exact.amount - fee : toLbtc(exact.amount, rate);
    const fromTokenAmount = afterFee + fee;
    const toTokenAmount = toSatoshis(afterFee, rate);

    if (afterFee < minimum) {
      throw new ValueError(
        `The amount must be at least ${fee + minimum} LBTC base units: a fee of ${fee} and ${minimum} to redeem`,
      );
    }

    if (minAmountOut !== undefined && toTokenAmount < minAmountOut) {
      throw new SwidgeError(
        `The payout of ${toTokenAmount} is below the minimum of ${minAmountOut}`,
        { reason: SwidgeErrorReason.COULD_NOT_MET_THRESHOLD },
      );
    }

    return { recipient, fromTokenAmount, toTokenAmount, fee };
  }

  private async _parseRecipient(recipient?: string): Promise<string> {
    if (!recipient) {
      throw new ValueError('A Bitcoin recipient address is required');
    }

    let outputScript: string;

    try {
      outputScript = await getOutputScript(recipient, this._env);
    } catch (error) {
      throw new ValueError(
        `Not a Bitcoin address for ${getBitcoinChain(this._env)}: ${recipient}`,
        { cause: error },
      );
    }

    if (!SEGWIT_OUTPUT_SCRIPT.test(outputScript)) {
      throw new ValueError(
        `Payouts go to P2WPKH, P2WSH or P2TR addresses only: ${recipient}`,
      );
    }

    return recipient;
  }

  private async _readRedeemTerms(): Promise<{
    fee: bigint;
    minimum: bigint;
    rate: bigint;
  }> {
    const tokenParameters = { token: Token.LBTC, ...this._getReadParameters() };

    return callProvider(async () => {
      const [feeBtc, minimumBtc, ratios] = await Promise.all([
        getRedeemFee(tokenParameters),
        getMinRedeemAmount(tokenParameters),
        getExchangeRatio({ env: this._env }),
      ]);
      const price = ratios[Token.LBTC]?.BTCTokenRatio;

      if (!price?.isGreaterThan(0)) {
        throw new Error('The API returned no LBTC:BTC rate');
      }

      return {
        fee: toSatoshiBigInt(feeBtc),
        minimum: toSatoshiBigInt(minimumBtc),
        rate: BigInt(price.shiftedBy(RATE_DECIMALS).toFixed(0)),
      };
    });
  }

  private async _buildTransaction(
    account: EvmAccountReadOnly,
    plan: UnstakePlan,
  ): Promise<EvmTransaction> {
    const address = await account.getAddress();
    const balance = await account.getTokenBalance(this._lbtcAddress);

    if (balance < plan.fromTokenAmount) {
      throw new SwidgeError(
        `The account holds ${balance} LBTC, less than ${plan.fromTokenAmount}`,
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
      await unstakeLBTC({
        signer,
        account: address as `0x${string}`,
        btcAddress: plan.recipient,
        amount: fromSatoshi(plan.fromTokenAmount.toString()).toFixed(),
        tokenIn: Token.LBTC,
        ...this._getReadParameters(),
      });

      if (!built.transaction?.to) {
        throw new Error('The SDK built no unstake transaction');
      }

      return built.transaction;
    });
  }

  private _assertFeeLimits(
    plan: UnstakePlan,
    config: SwidgeProtocolConfig,
  ): void {
    // The network fee is paid in the chain's native token, so a share of the
    // LBTC amount says nothing about it.
    if (config.maxNetworkFeeBps !== undefined) {
      throw new ValueError(
        'maxNetworkFeeBps is not supported: the network fee is not paid in LBTC',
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

  private _getFees(plan: UnstakePlan, networkFee: bigint): SwidgeFee[] {
    return [
      {
        type: 'protocol',
        amount: plan.fee,
        token: this._lbtcAddress,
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

  private _isLbtc(token: string): boolean {
    return token.toLowerCase() === this._lbtcAddress.toLowerCase();
  }

  private _isUnstakeBy(
    receipt: { to: string | null; from: string },
    address: string,
  ): boolean {
    return (
      receipt.to !== null &&
      this._isLbtc(receipt.to) &&
      receipt.from.toLowerCase() === address.toLowerCase()
    );
  }

  private _getLbtc(): SwidgeSupportedToken {
    return {
      token: this._lbtcAddress,
      chain: this._chainId,
      symbol: Token.LBTC,
      decimals: BTC_DECIMALS,
      address: this._lbtcAddress,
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
