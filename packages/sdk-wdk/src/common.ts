import { Env } from '@lombard.finance/sdk';
import { getOutputScript } from '@lombard.finance/sdk-common';
import {
  type IWalletAccount,
  type IWalletAccountReadOnly,
  ProviderErrorReason,
} from '@tetherto/wdk-wallet';
import {
  AccountRequiredError,
  type Blockchain,
  ProviderError,
  ValueError,
  WdkError,
} from '@tetherto/wdk-wallet/protocols';

export const BTC_DECIMALS = 8;

export const NATIVE_BTC = 'BTC';

export const BITCOIN_NAME = 'Bitcoin';

// Lombard's non-production environments run on signet.
const BITCOIN_CHAIN: Blockchain = 'bitcoin';
const BITCOIN_SIGNET_CHAIN: Blockchain = 'bitcoin-signet';

const SUPPORTED_ENVS: Env[] = [Env.prod, Env.stage, Env.testnet];

// The longest Bitcoin address, a bech32 one, has 90 characters. Parsing takes
// time that grows with the square of the input's length.
const MAX_BITCOIN_ADDRESS_LENGTH = 90;

const UNAUTHORIZED_JWT_ERROR = 'UnauthorizedWalletJwtError';

export function parseEnv(env: Env | undefined): Env {
  if (env !== undefined && !SUPPORTED_ENVS.includes(env)) {
    throw new ValueError(`Unsupported Lombard environment: ${env}`);
  }

  return env ?? Env.prod;
}

export function getBitcoinChain(env: Env): Blockchain {
  return env === Env.prod ? BITCOIN_CHAIN : BITCOIN_SIGNET_CHAIN;
}

/**
 * The output script that pays `address` on the environment's Bitcoin network.
 *
 * @throws the parser's error if `address` is no address there.
 */
export async function toOutputScript(
  address: string,
  env: Env,
): Promise<string> {
  if (address.length > MAX_BITCOIN_ADDRESS_LENGTH) {
    throw new Error(
      `Longer than the longest Bitcoin address, ${MAX_BITCOIN_ADDRESS_LENGTH} characters`,
    );
  }

  return getOutputScript(address, env);
}

export function getFullAccount(
  account: IWalletAccount | IWalletAccountReadOnly | undefined,
  action: string,
): IWalletAccount {
  const fullAccount = account as IWalletAccount | undefined;

  if (!fullAccount || typeof fullAccount.sign !== 'function') {
    throw new AccountRequiredError(`A full account is required to ${action}`);
  }

  return fullAccount;
}

/** Reports a Lombard SDK or API failure as a WDK `ProviderError`. */
export async function callProvider<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (error instanceof WdkError) {
      throw error;
    }

    const message = error instanceof Error ? error.message : String(error);
    const reason =
      error instanceof Error && error.name === UNAUTHORIZED_JWT_ERROR
        ? ProviderErrorReason.UNAUTHORIZED
        : ProviderErrorReason.INTERNAL_SERVER_ERROR;

    throw new ProviderError(message, { reason, cause: error });
  }
}
