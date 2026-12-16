# Migrating to `@lombard.finance/sdk` 6.0.0

> 6.0.0 collapses nine overlapping action verbs into three, requires a wallet token for per-account reads, and fixes two type-level defects that were silently degrading what your compiler could see. This guide shows the per-symbol migration with runnable code blocks.

End users with on-chain positions are unaffected. Most consumers do a mechanical migration once; two changes need a decision rather than a rename, and both are marked below.

**The old verbs are gone.** There are no deprecated delegators: `stake`, `unstake`, `redeem`, `stakeAndDeploy` and `depositAndDeploy` are removed, so every call site moves in one go. If you need more time, stay on `^5.5.0`.

---

## The three verbs

Nine verbs described the same three journeys. Which one you called depended on the asset and the chain rather than on what you were doing, so the same intent had a different name per route.

| Verb       | What it means                              | Replaces                                             |
| ---------- | ------------------------------------------ | ---------------------------------------------------- |
| `deposit`  | An asset becomes its L-asset               | `stake` (Solana)                                     |
| `withdraw` | An L-asset becomes the asset               | `unstake`, `redeem` (EVM, Solana, Sui, Starknet)     |
| `deploy`   | An asset becomes a protocol position       | `stakeAndDeploy`, `depositAndDeploy` (BTC)           |
| `claim`    | A pending BTC.b deposit is claimed as LBTC | `deposit` (EVM) — see [the double move](#evmdeposit) |

`evm.cancelWithdraw` and `evm.deploy` are removed, with the rest of the Bitcoin Earn vault functions: see [below](#the-bitcoin-earn-vault-functions-are-removed).

### `unstake` / `redeem` → `withdraw`

`withdraw` dispatches on `assetIn`, which is what distinguished the two calls anyway.

```ts
// Before (5.x)
const unstake = sdk.chain.evm.unstake({
  assetIn: AssetId.LBTC,
  assetOut: AssetId.BTC,
  sourceChain: Chain.ETHEREUM,
  destChain: Chain.BITCOIN_MAINNET,
});

const redeem = sdk.chain.evm.redeem({
  assetIn: AssetId.BTCb,
  assetOut: AssetId.BTC,
  sourceChain: Chain.AVALANCHE,
  destChain: Chain.BITCOIN_MAINNET,
});

// After (6.0.0)
const unstake = sdk.chain.evm.withdraw({
  assetIn: AssetId.LBTC, // → IEvmWithdrawLbtc
  assetOut: AssetId.BTC,
  sourceChain: Chain.ETHEREUM,
  destChain: Chain.BITCOIN_MAINNET,
});

const redeem = sdk.chain.evm.withdraw({
  assetIn: AssetId.BTCb, // → IEvmWithdrawBtcb
  assetOut: AssetId.BTC,
  sourceChain: Chain.AVALANCHE,
  destChain: Chain.BITCOIN_MAINNET,
});
```

The same applies to `sdk.chain.solana`. On Sui and Starknet there was only ever one withdrawal, so `withdraw` takes the same parameters `unstake` did.

The 5.x vault exit, `sdk.chain.evm.withdraw({ protocol })` with no `assetIn`, is removed: `evm.withdraw` now throws unless `assetIn` is LBTC or BTC.b. See [the Bitcoin Earn vault functions](#the-bitcoin-earn-vault-functions-are-removed).

### `stakeAndDeploy` / `depositAndDeploy` → `deploy`

`deploy` dispatches on `assetOut`, the intermediate asset the route passes through.

```ts
// Before
const viaLbtc = sdk.chain.btc.stakeAndDeploy({ ... });
const viaBtcb = sdk.chain.btc.depositAndDeploy({ ... });

// After
const viaLbtc = sdk.chain.btc.deploy({
  assetOut: AssetId.LBTC, // → IBtcDeployLbtc
  destChain: Chain.ETHEREUM,
  protocol: DeployProtocol.BitcoinEarn,
});

const viaBtcb = sdk.chain.btc.deploy({
  assetOut: AssetId.BTCb, // → IBtcDeployBtcb
  destChain: Chain.AVALANCHE,
  protocol: DeployProtocol.Silo,
});
```

The two routes differ in whether the signed amount is ratio-adjusted, so passing an asset with no vault route throws rather than picking one.

### `solana.stake` → `solana.deposit`

A pure rename; the parameters are identical.

### <a id="evmdeposit"></a>`evm.stake` → `evm.deposit`, and `evm.deposit` → `evm.claim`

Two moves at once, so read this one carefully if you call either.

`evm.stake` becomes `evm.deposit` — an asset becoming its L-asset is what the verb means everywhere else. That frees nothing on its own, because `evm.deposit` was already taken: it claimed a pending BTC.b deposit as LBTC. That meaning moves to `evm.claim`.

```ts
// Before (5.x)
const stake = sdk.chain.evm.stake({
  assetIn,
  assetOut,
  sourceChain,
  destChain,
});
const claim = sdk.chain.evm.deposit({
  assetIn,
  assetOut,
  sourceChain,
  destChain,
});

// After (6.0.0)
const deposit = sdk.chain.evm.deposit({
  assetIn,
  assetOut,
  sourceChain,
  destChain,
});
const claim = sdk.chain.evm.claim({
  assetIn,
  assetOut,
  sourceChain,
  destChain,
});
```

The two take **identical parameters**, so nothing about the call distinguishes them — a `deposit` call left unchanged silently becomes the other action. What saves you is the return type: only the claim has `setClaimData`, so a claim flow left on `deposit` fails to compile where it hands over the claim data. Both expose `needsApproval` and `approve()`, so code that only approves and executes compiles either way, and so does a call whose result is discarded: check those by hand.

---

## Reads now need a wallet token

Per-account routes on the API gateway are keyed by an address and require a wallet-signature JWT. The v2 portfolio lists (`getPortfolioDeposits`, `getPortfolioWithdrawals`, `getPortfolioBridges`) fail before sending without one, with a `missing-token` error naming the config field that fixes it.

Aggregate reads are unaffected.

Fee approvals and stake-and-bake permits need nothing from you. `getNetworkFeeSignature`, `storeNetworkFeeSignature`, `getUserStakeAndBakeSignature` and `storeStakeAndBakeSignature`, and the actions that call them, use the v2 routes when `auth` yields a token whose wallet is the address the route is for: the destination address, or the permit's owner when storing a permit. They use the v1 routes when there is no token, or when it is another wallet's, since the v2 routes refuse a token for any other address. On v2, nothing on file reads as `hasSignature: false` and an empty `expirationDate` rather than undefined, so check `hasSignature` rather than `expirationDate === undefined`; the permit list spans every token on the chain, so pass `tokenAddress` to `getUserStakeAndBakeSignature` when you know the token; and re-signing a stake-and-bake permit while one is on file replaces it rather than raising `StakeAndBakeSignatureExistsError`. The [CHANGELOG](./CHANGELOG.md) has the rest.

### Supply the token

```ts
const sdk = await createLombardSDK({
  env: Env.prod,
  providers: { evm: () => window.ethereum },
  auth: {
    getToken: async () => myStore.freshToken(),
    onUnauthorized: () => myStore.clear(),
  },
});
```

`getToken` is asynchronous so you can refresh. It is called per request, so a token acquired after the SDK is built is picked up without rebuilding it. Return `undefined` when you have no token: public routes still work, and only the per-account ones fail.

The synchronous `getAuthToken` still works and is deprecated. It could only hand back whatever you already held, which at a seven-day token lifetime means every long-lived session eventually attaches an expired token and takes a 401 instead of refreshing.

### Get a token in one call

```ts
const { jwt, expiresAt } = await sdk.walletAuth.signIn({
  address,
  chain: walletAuthChainName(chainId),
  sign: async (payload) => ({ signature: await wallet.signMessage(payload) }),
});
```

`signIn` runs challenge → sign → verify, and polls when the wallet is verified on chain. That branch is a property of the wallet, not a choice: an EOA on EVM, Solana or Sui is verified off-chain and the token is in the verify response, while a Safe or a Starknet account is verified through a contract call and only yields a token once polled. Handling only the first case works until the first contract wallet signs in, and then that user holds a signature and no token.

Signing stays with you — the SDK holds no key material, and every chain's wallets expose a different signing method.

`walletAuthChainName(chainId)` gives you the chain name those routes want, which is none of the three chain vocabularies the SDK already uses. It matters on the verify call: an EOA signature is ECDSA and verifies off-chain, but a contract wallet is verified by an ERC-1271 call _on the named chain_, so a Safe that exists only on Base and submitted as `ethereum` can never verify — and the challenge call before it returns 200 either way. Pass the wallet's actual connected chain.

---

## Two type-level fixes that may surface new errors

Both of these make your compiler see things it could not see before. If either produces new errors in your code, the errors were already latent.

### The shipped declarations no longer resolve to `any`

The build wrote one bundle per export subpath as `dist/<name>.js` beside a declaration tree at `dist/<name>/`, so every internal reference to `core`, `utils`, `vaults`, `metrics`, `defi`, `bridge`, `contracts` or `strategies` inside a `.d.ts` resolved to the JavaScript file and fell back to `any`.

`skipLibCheck: true` — the default in the Vite, Next and CRA templates — suppresses exactly those errors while leaving the types degraded, which is why it was invisible. Declarations now emit to `dist/types`. Import paths are unchanged; only the location of the declaration files inside the package moved.

**What you may see:** real type errors in code that was type-checking against `any`. In our own playground this surfaced three latent bugs, including a reference to a chain the SDK had removed.

### The asset a dispatching verb switches on is typed as a literal

`EvmUnstakeParams.assetIn` is now `'LBTC'` rather than `AssetId`, `EvmRedeemParams.assetIn` is `'BTC.b'`, and the Solana and BTC equivalents match.

This was load-bearing. The two parameter types were structurally identical, so `withdraw`'s BTC.b overload was unreachable: a BTC.b withdrawal resolved to the LBTC interface while returning the BTC.b action. Only the BTC.b one carries `approve()` and `needsApproval`, so the compiler forbade the ERC-20 approval that route requires. (In 5.x names: `IEvmUnstake` and `EvmRedeem`.)

Passing `AssetId.LBTC` or `AssetId.BTCb` directly needs no change and now gets the precise interface. If your asset is only known at runtime — from a form, typically — you match a fallback overload and get the union to narrow:

```ts
const action = sdk.chain.evm.withdraw(paramsFromForm); // IEvmWithdrawLbtc | IEvmWithdrawBtcb

if ('approve' in action) {
  await action.approve();
}
```

---

## The action classes and their types

The verbs dispatch on an asset now, so several classes serve one verb — which
means naming a class after a verb guarantees a collision. Classes are named
**verb + asset arm** instead, and the three names that were ambiguous are
**retired rather than reassigned**: `BtcDeposit`, `EvmDeposit` and `EvmWithdraw`
are owned by nothing, so a stale import is a compile error at the import line
instead of a silently different action at runtime.

| 5.x                   | 6.0.0                | built by                                                   |
| --------------------- | -------------------- | ---------------------------------------------------------- |
| `BtcStake`            | `BtcDepositLbtc`     | `btc.deposit({ assetOut: LBTC })`                          |
| `BtcDeposit`          | `BtcDepositBtcb`     | `btc.deposit({ assetOut: BTCb })`                          |
| `BtcStakeAndDeploy`   | `BtcDeployLbtc`      | `btc.deploy({ assetOut: LBTC })`                           |
| `BtcDepositAndDeploy` | `BtcDeployBtcb`      | `btc.deploy({ assetOut: BTCb })`                           |
| `EvmStake`            | `EvmDepositBtcb`     | `evm.deposit()`                                            |
| `EvmDeposit`          | `EvmClaim`           | `evm.claim()`                                              |
| `EvmUnstake`          | `EvmWithdrawLbtc`    | `evm.withdraw({ assetIn: LBTC })`                          |
| `EvmRedeem`           | `EvmWithdrawBtcb`    | `evm.withdraw({ assetIn: BTCb })`                          |
| `EvmWithdraw`         | removed              | see [below](#the-bitcoin-earn-vault-functions-are-removed) |
| `SolanaStake`         | `SolanaDepositBtcb`  | `solana.deposit()`                                         |
| `SolanaUnstake`       | `SolanaWithdrawLbtc` | `solana.withdraw({ assetIn: LBTC })`                       |
| `SolanaRedeem`        | `SolanaWithdrawBtcb` | `solana.withdraw({ assetIn: BTCb })`                       |
| `SuiUnstake`          | `SuiWithdraw`        | `sui.withdraw()`                                           |
| `StarknetUnstake`     | `StarknetWithdraw`   | `starknet.withdraw()`                                      |

Each class's `I*` interface, `*Params`, `*PrepareParams` and `*Progress` follow
the same rename — `IBtcStake` is `IBtcDepositLbtc`, `EvmUnstakeParams` is
`EvmWithdrawLbtcParams`, and so on.

**The one to read twice is `EvmDeposit`.** In 5.x that name meant _claim a
pending deposit_. It does not now mean the BTC.b deposit; it means nothing. The
claim action is `EvmClaim`, and the BTC.b deposit is `EvmDepositBtcb`. Had the
name been handed to the deposit action, a 5.x import would have kept compiling
while pointing at a different action.

Two status names moved with it. `EvmDepositStatus` used to be the claim action's
enum and is now the core narrowing; the claim enum is `EvmClaimStatus`. The
per-action aliases follow their classes: `EvmStakeStatus` is
`EvmDepositBtcbStatus`, `EvmUnstakeStatus` is `EvmWithdrawLbtcStatus`,
and `EvmRedeemStatus` is `EvmWithdrawBtcbStatus`. All of them were re-exports
of one `EvmOperationStatus`, so only the name changes. The 5.x
`EvmWithdrawStatus` and `EvmDeployStatus` belonged to the vault actions and go
with them. `EvmDeployStatus` no longer exists, but `EvmWithdrawStatus` now names
the core narrowing, so a 5.x import of it still compiles with a different
meaning.

---

## The nine event aliases are gone

`StakeEvent`, `DepositEvent`, `RedeemEvent`, `UnstakeEvent`, `DeployEvent`,
`WithdrawEvent`, `BridgeEvent`, `StakeAndDeployEvent` and
`DepositAndDeployEvent` — and their `*Map` counterparts — are removed. They were
deprecated aliases of `ActionEvent` / `ActionEventMap` in the first cut of
6.0.0; keeping them would have left the old vocabulary in every example anyone
copies, which is what this release exists to stop.

**Wire values are unchanged.** `action.on('progress', …)`, `'status-change'`,
`'completed'`, `'failed'` and `'error'` behave exactly as before, so a consumer
subscribing by string needs no change at all. Only the constants moved:

```ts
// Before (5.x and early 6.0.0)
import { StakeEvent } from '@lombard.finance/sdk';
action.on(StakeEvent.Progress, onProgress);

// After
import { ActionEvent } from '@lombard.finance/sdk';
action.on(ActionEvent.Progress, onProgress);
```

`StrategyEvent` and `StrategyEventMap` stay, because they were never
per-operation names — they are the one vocabulary, and were nine-member unions
of structurally identical types before.

---

## The vault protocol is named after the product, not the vendor

`DeployProtocol.Veda` is `DeployProtocol.BitcoinEarn`, and the value it carries
is `'bitcoinEarn'` rather than `'veda'`. The alias `DefiProtocol` moves with it.

```diff
- import { DeployProtocol } from '@lombard.finance/sdk';
- sdk.chain.btc.stakeAndDeploy({ destChain, protocol: DeployProtocol.Veda });
+ import { DeployProtocol } from '@lombard.finance/sdk';
+ sdk.chain.btc.deploy({ assetOut: AssetId.LBTC, destChain, protocol: DeployProtocol.BitcoinEarn });
```

The value changed as well as the member, so a hardcoded string needs updating
too:

```diff
- sdk.chain.btc.stakeAndDeploy({ destChain, protocol: 'veda' });
+ sdk.chain.btc.deploy({ assetOut: AssetId.LBTC, destChain, protocol: 'bitcoinEarn' });
```

`getAvailableProtocolsWithMetadata()` returns the new value and the label
`'Bitcoin Earn'`; code matching on either string sees the change.

There is no compatibility alias, so a missed call site is a compile error rather
than a silent success.

This reverses a note in `MIGRATION_5.md`, which kept `DefiProtocol.Veda` on the
grounds that it named a third-party protocol. The member's label had always been
`'Lombard DeFi Vault'`, so the key named the vendor while the value shown to
users named the product; this change settles that on the product. `Silo` keeps
its vendor name because there the vendor _is_ the product being selected.

Two names that look like they should have moved and did not:

- The internal `VEDA_VAULT_SPENDER_ABI` names a third party's contract. It is
  an external identifier, and renaming it would misdescribe what it addresses.
- The "Lombard DeFi Vault Strategy" under `@lombard.finance/sdk/strategies`
  (BTCoc) is a different product from the Bitcoin Earn vault. It keeps its
  name.

The EIP-712 `domainName` used when signing a deposit permit is unchanged.

---

## The Bitcoin Earn vault functions are removed

**Needs a decision** if you deposit into, withdraw from or read the Bitcoin Earn vault from EVM, or read Earn deposit history or points.

6.0.0 removes every EVM call into the Earn vault. Replace them with your own contract calls against the vault's contracts. Native BTC into Earn, `sdk.chain.btc.deploy({ protocol: DeployProtocol.BitcoinEarn })`, is unchanged.

| Removed                                                                                                                                                                                               | What it did                        |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| `sdk.chain.evm.deploy()`, `EvmDeploy`, `IEvmDeploy`, `EvmDeployParams`, `EvmDeployPrepareParams`, `EvmDeployProgress`, `EvmDeployStatus`                                                              | Deposited LBTC into the vault      |
| The vault arm of `sdk.chain.evm.withdraw()`, `EvmWithdrawVault`, `IEvmWithdrawVault`, `EvmWithdrawVaultParams`, `EvmWithdrawVaultPrepareParams`, `EvmWithdrawVaultProgress`, `EvmWithdrawVaultStatus` | Filed a vault withdrawal           |
| `sdk.chain.evm.cancelWithdraw()`, `EvmCancelWithdraw`, `IEvmCancelWithdraw`, `EvmCancelWithdrawParams`, `EvmCancelWithdrawProgress`                                                                   | Cancelled a vault withdrawal       |
| `sdk.api.vaultWithdrawals()`, `VaultWithdrawalsOptions`                                                                                                                                               | Read the vault withdrawal history  |
| `depositEarn`, `withdrawEarn`, `previewWithdrawEarn`, `cancelEarnWithdrawal`, `wrapToBtce`, `unwrapBtceToLbtcv` and their parameter and result types                                                  | The underlying contract calls      |
| `getEarnPosition`, `getBtceShares` and their parameter and response types                                                                                                                             | Read a vault position              |
| `getEarnWithdrawals`, `getEarnWithdrawalsAllChains`, `EarnWithdrawal`, `EarnWithdrawals`, `EarnWithdrawQueue`, `BoringWithdrawRequest` and the parameter types                                        | Read withdrawals                   |
| `getEarnApy`, `getEarnTVL`, `getEarnMinimumDeposit`, `previewEarnDeposit` and their parameter types                                                                                                   | Vault metrics and deposit previews |
| `BTCE_VAULT_CHAINS`, `BTCE_VAULT_CONTRACTS`, `BtceVaultChain`, `isBtceVaultChain`                                                                                                                     | Wrapper addresses                  |
| The `@lombard.finance/sdk/vaults` subpath                                                                                                                                                             | Exported the reads above           |

A stale import is a compile error at the import line. Untyped code that still calls `evm.withdraw({ protocol })` throws `Cannot withdraw undefined on EVM`.

### Removed reads

| Removed                                                                                | Why                                                                         | Instead                                                     |
| -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `getEarnDeposits`, `getEarnDepositsAllChains`, `EarnDeposit` and their parameter types | The deposit-history route is retired with no replacement                    | Read the BTCe wrapper's `Deposit` events on each Earn chain |
| `getEarnPoints`, `GetEarnPointsParameters`                                             | The points route answers 401 to every request; the points program has ended | Nothing: remove the call and any points UI                  |

---

## Reads renamed with the verbs

`sdk.api.unstakes()` is now `sdk.api.withdrawals()`:

```ts
// Before (5.x)
const records = await sdk.api.unstakes(address, { show_redeems: true });

// After (6.0.0)
const records = await sdk.api.withdrawals(address, { show_redeems: true });
```

Same arguments, same return type. `UnstakeOptions` is `WithdrawalOptions`; its fields keep the endpoint's names, and the records are still `Unstake[]` — renaming that type would misdescribe what the endpoint sends.

---

## The React hooks

`@lombard.finance/sdk-react` renames all four action hooks, the methods they return, and their types.

| before                                  | after                            |
| --------------------------------------- | -------------------------------- |
| `useBtcStake().stake()`                 | `useBtcDeposit().deposit()`      |
| `useBtcStakeAndBake().stakeAndDeploy()` | `useBtcDeploy().deploy()`        |
| `useEvmUnstake().unstake()`             | `useEvmWithdraw().withdraw()`    |
| `useNonEvmUnstake().unstake()`          | `useNonEvmWithdraw().withdraw()` |

`stakeAmount` becomes `depositAmount` on the two BTC hooks.

```ts
// Before (5.x)
const { stake, depositAddress, stakeAmount, status } = useBtcStake(sdk);

// After (6.0.0)
const { deposit, depositAddress, depositAmount, status } = useBtcDeposit(sdk);
```

Types move with them: `BtcStakeParams` → `BtcDepositParams`, `BtcStakeAndBakeParams` → `BtcDeployParams`, `EvmUnstakeParams` → `EvmWithdrawParams`, `NonEvmUnstakeParams` → `NonEvmWithdrawParams`. The three status vocabularies — `StakingPhase`/`StakingStatus`/`StakingProgressInfo`, `StakeAndBakePhase`/`StakeAndBakeStatus`/`StakeAndBakeProgressInfo`, `UnstakingPhase`/`UnstakingStatus` — become `Deposit*`, `Deploy*` and `Withdraw*`.

There are no aliases here, and none are needed: a hook is destructured at its call site, so every missing member is a compile error on the exact line that has to change.

---

## The deposit-address flow

`resolveDepositBtcAddress` derives the address from the authenticated session, so no signature ceremony is needed. It is the path to build on.

The signature-based path — `generateDepositBtcAddress`, and `getDepositBtcAddress` for reading back what it produced — is still exported and still works, and for some routes it is still the only option. The JWT route names the destination asset with an `ASSET_TYPE_*` identifier and only has one for LBTC and BTC.b, so a pair it cannot name has to go the signature way. That is a gap in the route rather than an error, so ask before you choose:

```ts
if (canResolveDepositBtcAddressWithJwt(chainId, token)) {
  // Preferred: no signature, control of the address proven by the token.
  const address = await resolveDepositBtcAddress({
    address: userAddress,
    chainId,
    token,
    walletJwt: jwt,
  });
} else {
  // The route has no identifier for this pair yet.
  const address = await generateDepositBtcAddress({
    /* … */
  });
}
```

So the signature path is **not** deprecated in 6.0.0. Deleting it would make those pairs unreachable rather than merely inconvenient; it goes when the JWT route can name every supported asset.

## What didn't change

- Event names and payloads on the wire.
- `btc.deposit` keeps its name as a _verb_, and now also covers what `btc.stake` did — see [the three verbs](#the-three-verbs) — and `evm.deposit` kept its name while changing its meaning, which is the one rename that can pass review unnoticed. The _classes_ behind them did move, and the ambiguous class names were retired rather than reassigned; see [the action classes](#the-action-classes-and-their-types).
- Contract interactions. The ABI method names this package calls are pinned by a test, precisely because a verb rename could otherwise reach one.
- Route labels (`lbtc-to-btc`, `btcb-to-vault`, …), which are analytics keys with history behind them.
- The wire vocabulary generally: `show_redeems` and `show_unstakes` are still the withdrawal endpoint's query parameters, `Unstake` is still the record it returns, and `stake-and-bake` is still the product name the permit routes use.
- Aggregate read helpers, which stay anonymous.

## Need help?

- File an issue at https://github.com/lombard-finance/sdk/issues
- Check the [CHANGELOG](./CHANGELOG.md) for the full breaking-change list.
