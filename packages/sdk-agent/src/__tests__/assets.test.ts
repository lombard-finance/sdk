import { describe, expect, it } from 'vitest';

import {
  buildAssetGlossary,
  LOMBARD_ASSETS,
  LOMBARD_ASSETS_GLOSSARY,
  resolveAssetByAddress,
  resolveAssetByName,
} from '../assets';
import { LOMBARD_SYSTEM_PROMPT } from '../prompt';

describe('LOMBARD_ASSETS', () => {
  it('includes LBTC and BTC.b', () => {
    const symbols = LOMBARD_ASSETS.map((a) => a.symbol);
    expect(symbols).toContain('LBTC');
    expect(symbols).toContain('BTC.b');
  });

  it('no longer lists the Bitcoin Earn share', () => {
    const symbols = LOMBARD_ASSETS.map((a) => a.symbol);
    expect(symbols).not.toContain('BTCe');
  });

  it('marks LBTC as yield-bearing and BTC.b as not', () => {
    const lbtc = LOMBARD_ASSETS.find((a) => a.symbol === 'LBTC');
    const btcb = LOMBARD_ASSETS.find((a) => a.symbol === 'BTC.b');
    expect(lbtc?.isYieldBearing).toBe(true);
    expect(btcb?.isYieldBearing).toBe(false);
  });

  it('has LBTC addresses on Ethereum mainnet and Sepolia (pulled from SDK)', () => {
    const lbtc = LOMBARD_ASSETS.find((a) => a.symbol === 'LBTC');
    expect(lbtc?.addresses[1]).toBeTruthy(); // ethereum
    expect(lbtc?.addresses[11155111]).toBeTruthy(); // sepolia
  });
});

describe('resolveAssetByName', () => {
  it('resolves canonical symbols (case-insensitive)', () => {
    expect(resolveAssetByName('LBTC')?.symbol).toBe('LBTC');
    expect(resolveAssetByName('lbtc')?.symbol).toBe('LBTC');
    expect(resolveAssetByName('BTC.b')?.symbol).toBe('BTC.b');
  });

  it('resolves common aliases', () => {
    expect(resolveAssetByName('BTCb')?.symbol).toBe('BTC.b');
    expect(resolveAssetByName('Lombard BTC')?.symbol).toBe('LBTC');
  });

  it('returns undefined for unknown tokens', () => {
    expect(resolveAssetByName('DOGE')).toBeUndefined();
    expect(resolveAssetByName('')).toBeUndefined();
    expect(resolveAssetByName('   ')).toBeUndefined();
  });
});

describe('resolveAssetByAddress', () => {
  it('resolves a known LBTC address on Ethereum', () => {
    const lbtc = LOMBARD_ASSETS.find((a) => a.symbol === 'LBTC');
    const addr = lbtc?.addresses[1];
    expect(addr).toBeTruthy();
    expect(resolveAssetByAddress(1, addr!)?.symbol).toBe('LBTC');
    // case-insensitive
    expect(resolveAssetByAddress(1, addr!.toUpperCase())?.symbol).toBe('LBTC');
  });

  it('returns undefined when the address is on a different chain', () => {
    const lbtc = LOMBARD_ASSETS.find((a) => a.symbol === 'LBTC');
    const addr = lbtc?.addresses[1];
    // ChainId 42 (kovan, defunct) — no LBTC deployed
    expect(resolveAssetByAddress(42, addr!)).toBeUndefined();
  });

  it('returns undefined for an unknown address', () => {
    expect(
      resolveAssetByAddress(1, '0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef'),
    ).toBeUndefined();
  });
});

describe('buildAssetGlossary / LOMBARD_ASSETS_GLOSSARY', () => {
  it("contains every asset's symbol", () => {
    const glossary = buildAssetGlossary();
    for (const a of LOMBARD_ASSETS) {
      expect(glossary).toContain(`**${a.symbol}**`);
    }
  });

  it('is included in LOMBARD_SYSTEM_PROMPT (auto-injected)', () => {
    expect(LOMBARD_SYSTEM_PROMPT).toContain(LOMBARD_ASSETS_GLOSSARY);
    expect(LOMBARD_SYSTEM_PROMPT).toContain('**LBTC**');
    expect(LOMBARD_SYSTEM_PROMPT).toContain('**BTC.b**');
  });
});
