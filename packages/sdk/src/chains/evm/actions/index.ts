/**
 * EVM Actions
 *
 * Exports for all EVM chain actions.
 *
 * @module chains/evm/actions
 */

// Stake action
export {
  createEvmStake,
  EvmDepositBtcb,
  type EvmDepositBtcbParams,
  type EvmDepositBtcbPrepareParams,
  type EvmDepositBtcbProgress,
  EvmDepositBtcbStatus,
  evmStake,
  type IEvmDepositBtcb,
} from './deposit-btcb';

// Withdraw action
export {
  createEvmWithdrawLbtc,
  EvmWithdrawLbtc,
  evmWithdrawLbtc,
  type EvmWithdrawLbtcParams,
  type EvmWithdrawLbtcPrepareParams,
  type EvmWithdrawLbtcProgress,
  EvmWithdrawLbtcStatus,
  type IEvmWithdrawLbtc,
} from './withdraw-lbtc';

// Deposit action
export {
  createEvmDeposit,
  EvmClaim,
  type EvmClaimParams,
  type EvmClaimPrepareParams,
  type EvmClaimProgress,
  EvmClaimStatus,
  evmDeposit,
  type IEvmClaim,
} from './claim';

// Redeem action
export {
  createEvmRedeem,
  evmRedeem,
  EvmWithdrawBtcb,
  type EvmWithdrawBtcbParams,
  type EvmWithdrawBtcbPrepareParams,
  type EvmWithdrawBtcbProgress,
  EvmWithdrawBtcbStatus,
  type IEvmWithdrawBtcb,
} from './withdraw-btcb';
