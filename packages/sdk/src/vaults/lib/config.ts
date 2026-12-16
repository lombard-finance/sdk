import { Abi, Address } from 'viem';

import { ChainId } from '../../common/chains';
import VEDA_VAULT_SPENDER_ABI from '../abi/VEDA_VAULT_SPENDER_ABI.json';

type ContractInfo = {
  abi: Abi;
  address: Address;
  chainId: ChainId;
};

/** A list of chains where stake and bake is enabled */
export const EARN_STAKE_AND_BAKE_CHAINS = [
  ChainId.ethereum,
  // Testnets:
  ChainId.sepolia,
];
export type EarnStakeAndBakeChain = (typeof EARN_STAKE_AND_BAKE_CHAINS)[number];
export const isEarnStakeAndBakeChain = (
  chainId: number,
): chainId is EarnStakeAndBakeChain =>
  EARN_STAKE_AND_BAKE_CHAINS.includes(chainId as EarnStakeAndBakeChain);

/** Stake and bake contracts */
export const EARN_VAULT_SPENDER_CONTRACTS: Record<
  EarnStakeAndBakeChain,
  ContractInfo
> = {
  [ChainId.ethereum]: {
    abi: VEDA_VAULT_SPENDER_ABI as Abi,
    address: '0xC8bbF6153D7Ba105f1399D992ebd32B0541996ef',
    chainId: ChainId.ethereum,
  },
  // Testnets:
  [ChainId.sepolia]: {
    abi: VEDA_VAULT_SPENDER_ABI as Abi,
    address: '0x77eD6a84fEF665156e81247ECbd43A847B8A6398',
    chainId: ChainId.sepolia,
  },
} as const;
