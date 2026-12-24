import {
  canResolveDepositBtcAddressWithJwt,
  type ChainId,
  Env,
  getApiConfig,
  type IDepositBtcAddressMetadata,
  type IResolvedDepositBtcAddress,
  isValidChain,
  requestWalletChallenge,
  resolveDepositBtcAddressWithMetadata,
  SANCTIONED_ADDRESS,
  Token,
  TOKEN_ADDRESSES,
  verifyWalletSignature,
} from '@lombard.finance/sdk';
import { type WalletChallengeResponse } from '@lombard.finance/sdk-common';
import {
  type IWalletAccount,
  type IWalletAccountReadOnly,
  ProviderErrorReason,
} from '@tetherto/wdk-wallet';
import {
  AccountRequiredError,
  type Blockchain,
  ProviderError,
  type SdaCreateDepositAddressOptions,
  type SdaDepositAddress,
  SdaError,
  SdaErrorReason,
  SdaProtocol,
  type SdaRoute,
  type SdaRoutesOptions,
  type SdaToken,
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
  toOutputScript,
} from './common';

export interface LombardSdaProtocolConfig {
  /** Lombard environment. Defaults to `prod`. */
  env?: Env;
  partnerId?: string;
  referrerCode?: string;
}

type OutputToken = Token.LBTC | Token.BTCb;

const OUTPUT_TOKENS: OutputToken[] = [Token.LBTC, Token.BTCb];

const TOKEN_BY_ASSET_TYPE: Record<string, OutputToken> = {
  lbtc: Token.LBTC,
  btcb: Token.BTCb,
};

// EOA signatures verify the same on every EVM chain, so the auth API only
// needs to know the network family.
const EVM_AUTH_CHAIN = 'ethereum';
const EVM_AUTH_CHAIN_TESTNET = 'ethereum_sepolia';

const EVM_ECOSYSTEM = 'evm';

const CHAINS_PATH = 'v2/chains';
const ASSETS_PATH = 'v2/assets';
const CATALOG_TIMEOUT_MS = 30_000;

const FETCH_TIMEOUT_ERROR = 'TimeoutError';

// Deposit addresses are P2WPKH outputs.
const DEPOSIT_OUTPUT_SCRIPT = /^0x0014[0-9a-f]{40}$/i;

// The plain-text sign-in message: when it was issued, the account, the nonce.
// The API keeps the text as a versioned template, so a new version needs a
// release of this package.
const SIGN_IN_PAYLOAD =
  /^I have read and accept the Terms of Service on \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z\. Account (0x[0-9a-fA-F]{40})\. Nonce: ([0-9a-f]+)$/;

interface CatalogChain {
  chain_id: string;
  name: string;
  ecosystem: string;
}

interface CatalogAsset {
  asset_type: string;
  chain: string | null;
  address: string;
}

interface DepositRoute {
  token: OutputToken;
  chainId: ChainId;
  // The network and the contract as the API names them: on Avalanche the
  // contract is the BTC.b adapter.
  network: string;
  assetAddress: string;
  tokenAddress: string;
}

/**
 * Bitcoin deposit addresses that mint LBTC or BTC.b to the account's address
 * on an EVM chain.
 *
 * The account proves it owns the destination by signing a wallet challenge,
 * so no captcha or address signature is involved, and the mint is claimed
 * automatically once the deposit is confirmed.
 */
export class LombardSdaProtocol extends SdaProtocol {
  private readonly _env: Env;
  private readonly _partnerId?: string;
  private readonly _referrerCode?: string;

  private _routes?: Promise<DepositRoute[]>;
  private _walletJwt?: {
    address: string;
    jwt: Promise<string>;
    issued: boolean;
  };

  constructor(
    account?: IWalletAccount | IWalletAccountReadOnly,
    config: LombardSdaProtocolConfig = {},
  ) {
    super(account as IWalletAccount);

    this._env = parseEnv(config.env);
    this._partnerId = config.partnerId;
    this._referrerCode = config.referrerCode;
  }

  async getSupportedRoutes(
    options: SdaRoutesOptions = {},
  ): Promise<SdaRoute[]> {
    const sourceChain = this._getSourceChain();

    if (
      (options.sourceChain !== undefined &&
        options.sourceChain !== sourceChain) ||
      (options.sourceToken !== undefined && options.sourceToken !== NATIVE_BTC)
    ) {
      return [];
    }

    const routes = await this._getRoutes();

    return routes
      .filter(
        (route) =>
          (options.outputAsset === undefined ||
            options.outputAsset === route.token) &&
          (options.destinationChain === undefined ||
            Number(options.destinationChain) === route.chainId),
      )
      .map((route) => ({
        sourceChains: [sourceChain],
        inputTokens: [this._getInputToken()],
        destinationChain: route.chainId,
        outputAsset: this._getOutputToken(route),
        reusable: true,
      }));
  }

  async createDepositAddress(
    options: SdaCreateDepositAddressOptions,
  ): Promise<SdaDepositAddress[]> {
    const account = getFullAccount(this._account, 'create a deposit address');
    const sourceChain = this._getSourceChain();

    if (
      options.sourceChains.length === 0 ||
      !options.sourceChains.every((chain) => chain === sourceChain)
    ) {
      throw new SdaError(`Only ${sourceChain} deposits are supported`, {
        reason: SdaErrorReason.ROUTE_NOT_SUPPORTED,
      });
    }

    const token = this._parseOutputToken(options.outputAsset);
    const address = await account.getAddress();

    // The wallet token only authorises the account's own address.
    if (
      options.destinationAddress !== undefined &&
      options.destinationAddress.toLowerCase() !== address.toLowerCase()
    ) {
      throw new ValueError(
        'The destination address must be the account address',
      );
    }

    const chainId = Number(options.destinationChain);
    const routes = await this._getRoutes();
    const route = routes.find(
      (candidate) => candidate.token === token && candidate.chainId === chainId,
    );

    if (!route) {
      throw new SdaError(
        `${token} cannot be minted on chain ${options.destinationChain}`,
        { reason: SdaErrorReason.ROUTE_NOT_SUPPORTED },
      );
    }

    const { address: depositAddress, metadata } =
      await this._resolveDepositAddress(account, address, route);

    if (depositAddress === SANCTIONED_ADDRESS) {
      throw new ValueError('The destination address is sanctioned');
    }

    if (!isBoundTo(metadata, address, route)) {
      throw new ProviderError(
        'The API returned a deposit address for another destination',
        { reason: ProviderErrorReason.INTERNAL_SERVER_ERROR },
      );
    }

    const depositScript = await toOutputScript(depositAddress, this._env).catch(
      (error: unknown) => {
        throw new ProviderError(
          `The API returned no Bitcoin address on ${sourceChain}`,
          { reason: ProviderErrorReason.INTERNAL_SERVER_ERROR, cause: error },
        );
      },
    );

    if (!DEPOSIT_OUTPUT_SCRIPT.test(depositScript)) {
      throw new ProviderError(
        `The API returned no P2WPKH deposit address on ${sourceChain}`,
        { reason: ProviderErrorReason.INTERNAL_SERVER_ERROR },
      );
    }

    return [
      {
        id: depositAddress,
        address: depositAddress,
        sourceChains: [sourceChain],
        supportedInputTokens: [this._getInputToken()],
        destinationChain: route.chainId,
        outputAsset: this._getOutputToken(route),
        destinationAddress: address,
        reusable: true,
      },
    ];
  }

  private async _resolveDepositAddress(
    account: IWalletAccount,
    address: string,
    route: DepositRoute,
  ): Promise<IResolvedDepositBtcAddress> {
    const resolve = (walletJwt: string) =>
      callProvider(() =>
        resolveDepositBtcAddressWithMetadata({
          address,
          chainId: route.chainId,
          token: route.token,
          walletJwt,
          partnerId: this._partnerId,
          referrerCode: this._referrerCode,
          env: this._env,
        }),
      );

    // Only a token from an earlier sign-in can have expired since.
    const saved = this._hasWalletJwt(address) && this._walletJwt?.issued;
    const walletJwt = this._getWalletJwt(account, address);

    try {
      return await resolve(await walletJwt);
    } catch (error) {
      if (
        !(error instanceof ProviderError) ||
        error.reason !== ProviderErrorReason.UNAUTHORIZED
      ) {
        throw error;
      }

      // A concurrent call may already have replaced the refused token.
      if (this._walletJwt?.jwt === walletJwt) {
        this._walletJwt = undefined;
      }

      if (!saved) {
        throw error;
      }

      return resolve(await this._getWalletJwt(account, address));
    }
  }

  private _hasWalletJwt(address: string): boolean {
    return this._walletJwt?.address.toLowerCase() === address.toLowerCase();
  }

  /**
   * The challenge is per address and consumed by the first verification, so
   * concurrent calls share one sign-in rather than racing for it.
   */
  private _getWalletJwt(
    account: IWalletAccount,
    address: string,
  ): Promise<string> {
    if (this._walletJwt && this._hasWalletJwt(address)) {
      return this._walletJwt.jwt;
    }

    const jwt = this._signIn(account, address).then(
      (token) => {
        if (this._walletJwt?.jwt === jwt) {
          this._walletJwt.issued = true;
        }

        return token;
      },
      (error: unknown) => {
        if (this._walletJwt?.jwt === jwt) {
          this._walletJwt = undefined;
        }

        throw error;
      },
    );

    this._walletJwt = { address, jwt, issued: false };

    return jwt;
  }

  private async _signIn(
    account: IWalletAccount,
    address: string,
  ): Promise<string> {
    const chain =
      this._env === Env.prod ? EVM_AUTH_CHAIN : EVM_AUTH_CHAIN_TESTNET;

    const challenge = await callProvider(() =>
      requestWalletChallenge({ address, chain, env: this._env }),
    );

    assertSignInChallenge(challenge, address);

    const signature = await account.sign(challenge.payload);

    const result = await callProvider(() =>
      verifyWalletSignature({
        address,
        payload: challenge.payload,
        signature,
        chain,
        clientSecret: challenge.clientSecret,
        env: this._env,
      }),
    );

    // Smart-contract accounts are verified on-chain and answer later.
    if (result.kind !== 'complete') {
      throw new AccountRequiredError(
        'An externally owned account is required: smart-contract accounts are not supported yet',
      );
    }

    return result.jwt;
  }

  /**
   * The routes come from the API's own catalogs rather than the SDK's token
   * table: the table lists contracts that exist, which is a wider set than
   * the chains the deposit route serves in a given environment.
   */
  private _getRoutes(): Promise<DepositRoute[]> {
    this._routes ??= this._fetchRoutes().catch((error: unknown) => {
      this._routes = undefined;
      throw error;
    });

    return this._routes;
  }

  private async _fetchRoutes(): Promise<DepositRoute[]> {
    const { baseApiV2Url } = getApiConfig(this._env);

    const [chains, assets] = await Promise.all([
      fetchList<CatalogChain>(`${baseApiV2Url}/${CHAINS_PATH}`, 'chains'),
      fetchList<CatalogAsset>(`${baseApiV2Url}/${ASSETS_PATH}`, 'assets'),
    ]);

    const evmChains = chains.filter(
      (chain) => chain.ecosystem === EVM_ECOSYSTEM,
    );

    return assets.flatMap((asset): DepositRoute[] => {
      const token = TOKEN_BY_ASSET_TYPE[asset.asset_type];
      const network = asset.chain;

      if (!token || typeof network !== 'string') {
        return [];
      }

      // Assets name the network (`ethereum_sepolia`), chains name the family
      // (`ethereum`) and carry the chain id the environment resolves it to.
      const chain =
        evmChains.find((candidate) => network === candidate.name) ??
        evmChains.find((candidate) => network.startsWith(`${candidate.name}_`));
      const chainId = Number(chain?.chain_id);

      if (
        !isValidChain(chainId) ||
        !canResolveDepositBtcAddressWithJwt(chainId, token)
      ) {
        return [];
      }

      const tokenAddress =
        findTokenAddress(token, chainId, this._env) ?? asset.address;

      return [
        { token, chainId, network, assetAddress: asset.address, tokenAddress },
      ];
    });
  }

  private _getSourceChain(): Blockchain {
    return getBitcoinChain(this._env);
  }

  private _parseOutputToken(outputAsset?: string): OutputToken {
    if (outputAsset === undefined) {
      return Token.LBTC;
    }

    const token = OUTPUT_TOKENS.find((candidate) => candidate === outputAsset);

    if (!token) {
      throw new SdaError(`Unsupported output asset: ${outputAsset}`, {
        reason: SdaErrorReason.ROUTE_NOT_SUPPORTED,
      });
    }

    return token;
  }

  private _getInputToken(): SdaToken {
    return {
      token: NATIVE_BTC,
      chain: this._getSourceChain(),
      symbol: NATIVE_BTC,
      decimals: BTC_DECIMALS,
      name: BITCOIN_NAME,
    };
  }

  private _getOutputToken(route: DepositRoute): SdaToken {
    return {
      token: route.token,
      chain: route.chainId,
      symbol: route.token,
      decimals: BTC_DECIMALS,
      address: route.tokenAddress,
    };
  }
}

/**
 * The account signs only the sign-in message for its own address: an EIP-191
 * signature over any other text could be presented elsewhere as the
 * account's. Expiry is left to the API, which refuses a late signature; read
 * against this device's clock it would refuse every sign-in on a clock that
 * runs ahead.
 */
function assertSignInChallenge(
  challenge: WalletChallengeResponse,
  address: string,
): void {
  const [, account, nonce] = SIGN_IN_PAYLOAD.exec(challenge.payload) ?? [];

  if (
    account?.toLowerCase() !== address.toLowerCase() ||
    nonce !== challenge.nonce
  ) {
    throw new ProviderError(
      'The API issued a sign-in message this protocol does not sign',
      { reason: ProviderErrorReason.INTERNAL_SERVER_ERROR },
    );
  }
}

// A deposit to an address bound to another account, network or contract mints
// there instead.
function isBoundTo(
  metadata: IDepositBtcAddressMetadata | undefined,
  address: string,
  route: DepositRoute,
): boolean {
  return (
    metadata?.destinationChain === route.network &&
    metadata.destinationAddress?.toLowerCase() === address.toLowerCase() &&
    metadata.destinationAssetAddress?.toLowerCase() ===
      route.assetAddress.toLowerCase()
  );
}

// The catalog lists the adapter in place of BTC.b on Avalanche, so the SDK's
// table, which holds both, gives the token where it has one.
function findTokenAddress(
  token: OutputToken,
  chainId: ChainId,
  env: Env,
): string | undefined {
  const entry = TOKEN_ADDRESSES[token]?.[env]?.[chainId];

  return typeof entry === 'string' ? entry : entry?.token;
}

async function fetchList<T>(url: string, key: string): Promise<T[]> {
  let response: Response;

  try {
    response = await fetch(url, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(CATALOG_TIMEOUT_MS),
    });
  } catch (error) {
    throw new ProviderError(`Request to ${url} failed`, {
      reason: isTimeout(error)
        ? ProviderErrorReason.REQUEST_TIMEOUT
        : ProviderErrorReason.NETWORK_ERROR,
      cause: error,
    });
  }

  if (!response.ok) {
    throw new ProviderError(
      `Request to ${url} failed with status ${response.status}`,
      { reason: ProviderErrorReason.INTERNAL_SERVER_ERROR },
    );
  }

  let body: unknown;

  try {
    body = await response.json();
  } catch (error) {
    // The timeout also covers reading the body.
    if (isTimeout(error)) {
      throw new ProviderError(`Request to ${url} timed out`, {
        reason: ProviderErrorReason.REQUEST_TIMEOUT,
        cause: error,
      });
    }

    throw new ProviderError(`Request to ${url} returned no JSON`, {
      reason: ProviderErrorReason.INTERNAL_SERVER_ERROR,
      cause: error,
    });
  }

  const list = (body as Record<string, unknown> | null)?.[key];

  if (!Array.isArray(list)) {
    throw new ProviderError(`Request to ${url} returned no ${key}`, {
      reason: ProviderErrorReason.INTERNAL_SERVER_ERROR,
    });
  }

  return list as T[];
}

function isTimeout(error: unknown): boolean {
  return error instanceof Error && error.name === FETCH_TIMEOUT_ERROR;
}
