/**
 * The Earn vault functions are gone from every public entry.
 *
 * - `getEarnPoints` read a points route that now answers 401 to everyone.
 * - `getEarnDeposits` and `getEarnDepositsAllChains` read a deposit-history
 *   route with no replacement.
 * - The vault reads, deposits, withdrawals and cancels, and the `./vaults`
 *   entry that carried some of them, are removed; consumers call the vault
 *   contracts themselves.
 *
 * A name that reappears here is a removed function coming back.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import * as root from '../../..';
import { collectExports } from '../../helpers/collectExports';

const SRC = join(__dirname, '../../..');
const ENTRIES_DIR = join(SRC, 'entries');

const RETIRED = [
  'getEarnPoints',
  'GetEarnPointsParameters',
  'getEarnDeposits',
  'getEarnDepositsAllChains',
  'GetEarnDepositsParameters',
  'GetEarnDepositsAllChainsParameters',
  'EarnDeposit',
  'getEarnWithdrawals',
  'getEarnWithdrawalsAllChains',
  'EarnWithdrawal',
  'EarnWithdrawals',
  'getEarnApy',
  'getEarnTVL',
  'getEarnMinimumDeposit',
  'previewEarnDeposit',
  'getEarnPosition',
  'getBtceShares',
  'depositEarn',
  'withdrawEarn',
  'previewWithdrawEarn',
  'cancelEarnWithdrawal',
  'wrapToBtce',
  'unwrapBtceToLbtcv',
  'BoringWithdrawRequest',
  'BTCE_VAULT_CHAINS',
  'BTCE_VAULT_CONTRACTS',
  'isBtceVaultChain',
  'EvmDeploy',
  'EvmWithdrawVault',
  'EvmCancelWithdraw',
];

const entries = [
  'index.ts',
  ...readdirSync(ENTRIES_DIR)
    .filter((f) => f.endsWith('.ts'))
    .map((f) => `entries/${f}`),
];

describe('retired Earn functions', () => {
  it.each(entries)('are not exported from %s', (rel) => {
    const names = collectExports(readFileSync(join(SRC, rel), 'utf8'));
    expect(names.filter((n) => RETIRED.includes(n))).toEqual([]);
  });

  it('are absent at runtime from the root entry', () => {
    for (const name of RETIRED) {
      expect(root).not.toHaveProperty(name);
    }
  });

  it('leave no ./vaults entry', () => {
    expect(readdirSync(ENTRIES_DIR)).not.toContain('vaults.ts');
  });
});
