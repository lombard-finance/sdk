# 0.1.0

### Added

- `LombardSdaProtocol`, a WDK Smart Deposit Address protocol: `getSupportedRoutes` and `createDepositAddress` for Bitcoin deposit addresses that mint LBTC or BTC.b to the account on an EVM chain.
- `LombardSwidgeProtocol`, a WDK swidge protocol that redeems LBTC or BTC.b on an EVM chain to a Bitcoin address (BTC.b on Avalanche excepted): `quoteSwidge`, `swidge`, `getSwidgeStatus`, `getSupportedChains` and `getSupportedTokens`.
