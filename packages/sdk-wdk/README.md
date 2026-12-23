# @lombard.finance/sdk-wdk

Smart Deposit Address protocol for [WDK](https://docs.wdk.tether.io). It issues a Bitcoin deposit address that mints LBTC or BTC.b to the wallet's EVM account.

The account signs one wallet challenge. There is no captcha and no separate address signature, and the mint is claimed automatically once the deposit is confirmed.

## Usage

```js
import WDK from '@tetherto/wdk';
import WalletManagerEvm from '@tetherto/wdk-wallet-evm';
import { LombardSdaProtocol } from '@lombard.finance/sdk-wdk';

const wdk = new WDK(seed)
  .registerWallet('ethereum', WalletManagerEvm, { provider })
  .registerProtocol('ethereum', 'lombard', LombardSdaProtocol, { env: 'prod' });

const account = await wdk.getAccount('ethereum', 0);
const lombard = account.getSdaProtocol('lombard');

const [deposit] = await lombard.createDepositAddress({
  sourceChains: ['bitcoin'],
  destinationChain: 1,
  outputAsset: 'LBTC',
});

// Send BTC to deposit.address. The address is reusable.
```

`getSupportedRoutes()` lists every destination chain and output asset, read from the API's chain and asset catalogs. Non-production environments take deposits on signet (`bitcoin-signet`). Supported environments: `prod`, `stage` and `testnet`.

The catalogs and the wallet token from the sign-in are kept per protocol instance, so several addresses from one instance take one signature. `getSdaProtocol()` builds a new instance on every call: keep the one it returns. API failures are thrown as WDK `ProviderError`, with the original error as `cause`.

## Methods

| Method                    | Status                                                 |
| ------------------------- | ------------------------------------------------------ |
| `getSupportedRoutes`      | Implemented                                            |
| `createDepositAddress`    | Implemented                                            |
| `quoteDeposit`            | Not implemented                                        |
| `getTransfers`            | Not implemented                                        |
| `getTransfersByRecipient` | Not implemented                                        |
| `getTransfer`             | Not implemented                                        |
| `getDepositAddress`       | Not implemented                                        |
| `deriveDepositAddress`    | Not supported: the API issues the address              |
| `renewDepositAddress`     | Not supported: addresses are reusable and do not lapse |
| `recoverDepositAddress`   | Not implemented                                        |
| `disableDepositAddress`   | Not implemented                                        |

Methods not implemented here are inherited from WDK's `SdaProtocol` and throw `UnsupportedOperationError`. Next up: `quoteDeposit` and the `getTransfers` family.

Not yet supported either: smart-contract accounts (their signature is verified asynchronously) and a Bare entry point.

`yarn prototype` runs the flow against stage with a throwaway seed.
