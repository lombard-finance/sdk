/**
 * EVM chain types and actions
 *
 * Import from '@lombard.finance/sdk/evm' for EVM-specific functionality.
 */

// EVM chain actions
export { EvmActions, evmActions } from '../chains/evm/EvmActions';

// Shared EVM utilities (fee authorization)
export type { FeeAuthState } from '../chains/evm/shared/feeAuth';

// EVM types and direct actions
export type {
  EvmClaimParams,
  EvmClaimPrepareParams,
  EvmClaimProgress,
  EvmDepositBtcbParams,
  EvmDepositBtcbPrepareParams,
  EvmDepositBtcbProgress,
  EvmWithdrawBtcbParams,
  EvmWithdrawBtcbPrepareParams,
  EvmWithdrawBtcbProgress,
  EvmWithdrawLbtcParams,
  EvmWithdrawLbtcPrepareParams,
  EvmWithdrawLbtcProgress,
  IEvmClaim,
  IEvmDepositBtcb,
  IEvmWithdrawBtcb,
  IEvmWithdrawLbtc,
} from '../chains/evm';
export {
  EvmClaimStatus,
  EvmDepositBtcbStatus,
  EvmWithdrawBtcbStatus,
  EvmWithdrawLbtcStatus,
} from '../chains/evm';

// EVM status
export { EvmOperationStatus } from '../shared/constants/statusConstants';

// EVM module
export type {
  FeeAuthorizationResult,
  StoredFeeSignature,
} from '../modules/evmModule';
export { evmModule, type EvmService } from '../modules/evmModule';

// EVM signer support
export {
  createAccountFromSigner,
  createWalletClientFromSigner,
  type DispatchCallback,
  type EvmTransactionRequest,
  type SignerAdapter,
  SignerError,
  validateTransactionRequest,
} from '../clients/evm-signer-adapter';

// EVM chain utilities
export {
  addChain,
  type AddChainParameters,
  allChains,
  bob,
  bobSepolia,
  CHAIN_ID_TO_LLAMA_CHAIN_NAME_MAP,
  CHAIN_ID_TO_VIEM_CHAIN_MAP,
  ChainId,
  getChain,
  getLlamaChainName,
  isEthereumChain,
  isKatanaChain,
  isMegaethChain,
  isMonadChain,
  isStableChain,
  isValidChain,
  katana,
  megaeth,
  monad,
  RETIRED_CHAIN_IDS,
  type RetiredChainId,
  stable,
  tac,
} from '../common/chains';

// Fee requirements
export {
  AUTO_MINT_FEE_CHAINS,
  requiresAutoMintFee,
} from '../common/fee-requirements';

// EVM token addresses
export {
  EVM_LBTC_ADDRESSES,
  getTokenAddressForChain,
  getTokenByAddress,
  TOKEN_ADDRESSES,
} from '../tokens/token-addresses';
