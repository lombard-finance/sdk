# @lombard.finance/sdk-wdk

Lombard protocols for [WDK](https://docs.wdk.tether.io):

- `LombardSdaProtocol` issues a Bitcoin deposit address that mints LBTC or BTC.b to the wallet's EVM account.
- `LombardSwidgeProtocol` redeems LBTC or BTC.b from the wallet's EVM account to a Bitcoin address.

Supported environments: `prod`, `stage` and `testnet`. Non-production environments run on signet (`bitcoin-signet`). Lombard SDK and API failures are thrown as WDK `ProviderError`, with the original error as `cause`.

## Deposits: BTC to LBTC

The account signs one wallet challenge. There is no captcha and no separate address signature, and the mint is claimed automatically once the deposit is confirmed.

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

`getSupportedRoutes()` lists every destination chain and output asset, read from the API's chain and asset catalogs. The output asset's address comes from the SDK's token table where it lists the chain, so BTC.b on Avalanche is the token, not its adapter.

The account signs only the plain-text sign-in message for its own address; any other message from the API is refused with `ProviderError`. The API keeps that text as a versioned template, so a new version of it needs a release of this package. Expiry is left to the API. A deposit address is refused the same way unless the API bound it to the account, the destination chain and the asset asked for, and it is a P2WPKH address on the environment's Bitcoin network.

The catalogs and the wallet token from the sign-in are kept per protocol instance, so several addresses from one instance take one signature. `getSdaProtocol()` builds a new instance on every call: keep the one it returns.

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

## Redeem: LBTC and BTC.b to BTC

One protocol serves one EVM chain, set by `chainId`, and redeems whichever of LBTC and BTC.b the chain has. BTC.b on Avalanche is not supported: it redeems through an adapter after a separate approval. The token contract burns the tokens in the transaction the account sends; the BTC is paid out later.

```js
import { LombardSwidgeProtocol } from '@lombard.finance/sdk-wdk';

wdk.registerProtocol('ethereum', 'lombard', LombardSwidgeProtocol, {
  chainId: 1,
  env: 'prod',
});

const redeem = account.getSwidgeProtocol('lombard');
// LBTC and BTC.b on the chain, then BTC
const [lbtc] = await redeem.getSupportedTokens();

const options = {
  fromToken: lbtc.token,
  toToken: 'BTC',
  toChain: 'bitcoin',
  recipient: 'bc1q...',
  fromTokenAmount: 100_000n, // token base units; or toTokenAmount in satoshis
};

const quote = await redeem.quoteSwidge(options);
const { id } = await redeem.swidge(options);
const { status } = await redeem.getSwidgeStatus(id);
```

The redeem fee is taken from the amount, and what is left has to reach the contract's minimum. BTC.b pays out one to one. LBTC pays out at the LBTC:BTC rate, read from the API when quoting: `toTokenAmount` is an estimate at that rate, rounded down, and an exact-out amount burns enough LBTC to reach it. The quote reports the redeem fee as a `protocol` fee in the redeemed token with `included: true`, next to the `network` fee in the chain's native token.

The contract takes no minimum payout: the fee and the rate in force when the redeem is mined decide it. A quote's `toTokenAmountMin` is therefore `0`, and `swidge` leaves it out. `minAmountOut` and `maxProtocolFeeBps` are checked against the figures read before sending, not by the contract.

Before the account sends anything, the transaction the SDK built is decoded and checked against the redeem planned for the same options: the token contract, no value, a redeem call, the recipient's output script and the amount.

Payouts go to P2WPKH, P2WSH and P2TR addresses only; the contract refuses the others. A recipient longer than 90 characters is refused without being parsed.

A chain where redeems are switched off on the token's router still lists its tokens; the quote then fails with `ProviderError` from the SDK's simulation, before anything is sent.

`swidge` returns the transaction hash as `id`. `getSwidgeStatus` reads the account's redeems from the API and returns `completed` with the Bitcoin payout transaction once it is sent. A reverted redeem and a transaction replaced before it was mined are `failed`. A listed redeem awaiting its payout is `pending`, a sanctioned one included: it is held for review and may still be paid out. A transaction still in the mempool, or mined and not listed yet, is `pending`. A hash the chain does not know, or a mined transaction other than the account's call to redeem the token for BTC, throws `NoSuchElementError`: the call is read from the transaction's input through the RPC below, so a transfer or a redeem to BTC.b is refused whether it succeeded or not. If that RPC has not seen a transaction the account's provider already has, the status throws `ProviderError` until it does; pass the account's own node as `rpcUrl` to avoid the gap.

| Method                  | Status                                                      |
| ----------------------- | ----------------------------------------------------------- |
| `quoteSwidge`           | Implemented. Needs an account holding the amount            |
| `swidge`                | Implemented                                                 |
| `getSwidgeStatus`       | Implemented                                                 |
| `getSupportedChains`    | Implemented                                                 |
| `getSupportedTokens`    | Implemented                                                 |
| `quoteSwap`, `swap`     | Not supported: the payout is on Bitcoin, not the same chain |
| `quoteBridge`, `bridge` | Not supported: the token changes to BTC                     |

`maxProtocolFeeBps` caps the redeem fee, in whole basis points of the amount. `maxNetworkFeeBps` is refused: the network fee is not paid in the redeemed token, so a share of the amount says nothing about it.

The SDK reads the token contract and simulates the call through its own RPC for the chain; pass `rpcUrl` to use another. The transaction carries the configured `chainId`, so an account on another chain refuses it.
