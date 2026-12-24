import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

import { describe, expect, it } from 'vitest';

const requireFromTest = createRequire(import.meta.url);
const lockfile = readFileSync(
  join(__dirname, '../../../../../../yarn.lock'),
  'utf8',
);

function lockedVersions(name: string): string[] {
  const versions: string[] = [];
  const lines = lockfile.split('\n');
  lines.forEach((line, i) => {
    if (line.startsWith(`${name}@`) || line.startsWith(`"${name}@`)) {
      const match = /^ {2}version: (.+)$/.exec(lines[i + 1] ?? '');
      if (match) versions.push(match[1]);
    }
  });
  return versions;
}

function atLeast(version: string, minimum: string): boolean {
  const a = version.split('.').map(Number);
  const b = minimum.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return true;
}

describe('patched transitive dependencies', () => {
  it('locks only patched versions of toml (>= 5.0.1)', () => {
    const versions = lockedVersions('toml');
    expect(versions.length).toBeGreaterThan(0);
    for (const version of versions) {
      expect(atLeast(version, '5.0.1'), `toml@${version}`).toBe(true);
    }
  });

  it('locks no decode-uri-component older than 0.5.1', () => {
    for (const version of lockedVersions('decode-uri-component')) {
      expect(atLeast(version, '0.5.1'), `decode-uri-component@${version}`).toBe(
        true,
      );
    }
  });

  it('locks only patched versions of cross-spawn 7 (>= 7.1.1)', () => {
    // 7.0.x mishandles batch files and quoting on Windows; 7.1.1 is the
    // first release with every fix.
    const versions = lockedVersions('cross-spawn');
    expect(versions.length).toBeGreaterThan(0);
    for (const version of versions) {
      if (version.split('.')[0] !== '7') continue;
      expect(atLeast(version, '7.1.1'), `cross-spawn@${version}`).toBe(true);
    }
  });

  it('locks only tar 8.0.2 or later', () => {
    // Every release before 8.0.2 is in range of an extraction advisory. tar
    // arrives only through node-gyp, which moved to tar 8 in 13.2.
    const versions = lockedVersions('tar');
    expect(versions.length).toBeGreaterThan(0);
    for (const version of versions) {
      expect(atLeast(version, '8.0.2'), `tar@${version}`).toBe(true);
    }
  });

  it('locks only patched versions of ws', () => {
    // Until 5.2.8, 6.2.7, 7.5.14 and 8.23.0 ws queues a pong for every ping
    // it receives, without a limit. Majors before 5 were never patched.
    const floors: Record<string, string> = {
      0: '5.2.8',
      1: '5.2.8',
      2: '5.2.8',
      3: '5.2.8',
      4: '5.2.8',
      5: '5.2.8',
      6: '6.2.7',
      7: '7.5.14',
      8: '8.23.0',
    };
    const versions = lockedVersions('ws');
    expect(versions.length).toBeGreaterThan(0);
    for (const version of versions) {
      const floor = floors[version.split('.')[0]];
      if (floor === undefined) continue;
      expect(atLeast(version, floor), `ws@${version}`).toBe(true);
    }
  });

  it('locks only axios 1.22.0 or later', () => {
    // Before 1.21.0 a polluted Object.prototype crashes the fetch adapter's
    // signal cleanup; before 1.22.0 a slash-only baseURL lets an absolute
    // request URL through. The packages take axios as a peer, so this covers
    // the copy the tests and examples run.
    const versions = lockedVersions('axios');
    expect(versions.length).toBeGreaterThan(0);
    for (const version of versions) {
      expect(atLeast(version, '1.22.0'), `axios@${version}`).toBe(true);
    }
  });

  it('locks only es-toolkit 1.53.1 or later', () => {
    // compat/template compiles its options into source before 1.53.1. It
    // arrives through WalletConnect, which pins an exact version.
    const versions = lockedVersions('es-toolkit');
    expect(versions.length).toBeGreaterThan(0);
    for (const version of versions) {
      expect(atLeast(version, '1.53.1'), `es-toolkit@${version}`).toBe(true);
    }
  });

  it('locks no ip-address older than 10.7.4', () => {
    // node-gyp 12 brought it in through socks; 13 no longer does, so an
    // empty list is fine here.
    for (const version of lockedVersions('ip-address')) {
      expect(atLeast(version, '10.7.4'), `ip-address@${version}`).toBe(true);
    }
  });

  it('locks no vue-template-compiler', () => {
    // Every release is affected and none is patched; it only ever arrived
    // through vite-plugin-dts 3, which no package builds with.
    expect(lockedVersions('vue-template-compiler')).toEqual([]);
  });

  it('parses TOML the way the Anchor workspace loader does', () => {
    const toml = requireFromTest('toml');
    const parsed = toml.parse(
      '[programs.localnet]\nlombard = "11111111111111111111111111111111"\n',
    );
    expect(parsed.programs.localnet.lombard).toBe(
      '11111111111111111111111111111111',
    );
  });

  it('does not let a TOML document write to Object.prototype', () => {
    const toml = requireFromTest('toml');
    try {
      toml.parse('[__proto__]\npolluted = true\n');
    } catch {
      // rejecting the document is also acceptable
    }
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('loads the WalletConnect provider that wagmi connectors depend on', async () => {
    const provider = await import('@walletconnect/ethereum-provider');
    expect(typeof provider.EthereumProvider.init).toBe('function');
  });
});

// Lowest patched release per major line. A locked version on a major that has
// no rule is out of the advisory's range and is accepted.
const PATCHED_FLOORS: Record<string, Record<number, string>> = {
  '@babel/core': { 7: '7.29.1' },
  '@humanfs/node': { 0: '0.16.8' },
  '@vitest/mocker': { 4: '4.1.12' },
  ajv: { 6: '6.14.0', 8: '8.18.0' },
  'bn.js': { 4: '4.12.3', 5: '5.2.3' },
  fflate: { 0: '0.8.3' },
  'fast-uri': { 3: '3.1.9' },
  glob: { 9: '14.0.2', 10: '14.0.2', 11: '14.0.2', 13: '14.0.2', 14: '14.0.2' },
  hono: { 4: '4.13.26' },
  minimatch: { 11: '11.0.10' },
  parse5: { 7: '8.1.1', 8: '8.1.1' },
  pbkdf2: { 3: '3.1.7' },
  qs: { 6: '6.16.1' },
  'react-router': { 7: '7.18.0' },
  'react-router-dom': { 7: '7.18.0' },
  semver: {
    0: '5.7.3',
    1: '5.7.3',
    2: '5.7.3',
    3: '5.7.3',
    4: '5.7.3',
    5: '5.7.3',
    6: '6.3.2',
    7: '7.8.6',
  },
  turbo: { 2: '2.9.14' },
  uuid: { 8: '11.1.1', 9: '11.1.1', 10: '11.1.1', 11: '11.1.1' },
  yaml: { 2: '2.8.3' },
  zod: { 4: '4.6.6' },
};

describe('patched dependency advisories (medium and low severity)', () => {
  for (const [name, floors] of Object.entries(PATCHED_FLOORS)) {
    it(`locks no vulnerable release of ${name}`, () => {
      const versions = lockedVersions(name);
      // An empty list would mean the lookup matched nothing, not that the
      // package is safe.
      expect(versions.length).toBeGreaterThan(0);
      for (const version of versions) {
        const floor = floors[Number(version.split('.')[0])];
        if (floor === undefined) continue;
        expect(atLeast(version, floor), `${name}@${version}`).toBe(true);
      }
    });
  }

  it('locks esbuild outside the affected 0.27.3 - 0.28.0 range', () => {
    const versions = lockedVersions('esbuild');
    expect(versions.length).toBeGreaterThan(0);
    for (const version of versions) {
      const vulnerable =
        atLeast(version, '0.27.3') && !atLeast(version, '0.28.1');
      expect(vulnerable, `esbuild@${version}`).toBe(false);
    }
  });

  it('bundles a patched zod into this package', () => {
    // zod is bundled rather than external, so the copy resolved here is the
    // one consumers run.
    const { version } = requireFromTest('zod/package.json');
    expect(atLeast(version, '4.6.6'), `zod@${version}`).toBe(true);
  });

  it('locks jayson 5 and no stream-json', () => {
    // jayson 4 is the only consumer of stream-json; 5 parses streams natively.
    expect(lockedVersions('stream-json')).toEqual([]);
    const versions = lockedVersions('jayson');
    expect(versions.length).toBeGreaterThan(0);
    for (const version of versions) {
      expect(Number(version.split('.')[0]), `jayson@${version}`).toBe(5);
    }
  });

  it('keeps the Solana RPC client working on jayson 5', async () => {
    // @solana/web3.js asks for jayson ^4 but loads only its browser client,
    // whose API 5 keeps. jayson 5 generates request ids with
    // crypto.randomUUID, falling back to crypto.getRandomValues.
    const { Connection, PublicKey } = requireFromTest('@solana/web3.js');
    const requests: { id: unknown; method: string }[] = [];
    const connection = new Connection('http://localhost:8899', {
      fetch: async (_url: string, init: { body: string }) => {
        const request = JSON.parse(init.body);
        requests.push(request);
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: request.id,
            result: { context: { slot: 1 }, value: 42 },
          }),
          { headers: { 'Content-Type': 'application/json' } },
        );
      },
    });

    await expect(
      connection.getBalance(new PublicKey('11111111111111111111111111111111')),
    ).resolves.toBe(42);
    expect(requests).toHaveLength(1);
    expect(requests[0].method).toBe('getBalance');
    expect(requests[0].id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it('locks bigint-buffer only as the pure-JS shim', () => {
    // bigint-buffer 1.1.5 is the last release, and its native binding has no
    // input checks. The shim keeps the API and validates every argument.
    const locked = {
      shim: lockfile.includes(
        'resolution: "@layerzerolabs/bigint-buffer-shim@npm:',
      ),
      original: lockfile.includes('resolution: "bigint-buffer@npm:'),
    };
    expect(locked).toEqual({ shim: true, original: false });
  });

  it('encodes SPL token amounts through the shim', () => {
    const { PublicKey } = requireFromTest('@solana/web3.js');
    const { createTransferCheckedInstruction } =
      requireFromTest('@solana/spl-token');
    const key = new PublicKey('11111111111111111111111111111111');
    const maxU64 = 2n ** 64n - 1n;
    const transfer = (amount: bigint) =>
      createTransferCheckedInstruction(key, key, key, key, amount, 8);

    expect(Buffer.from(transfer(maxU64).data).toString('hex')).toBe(
      '0cffffffffffffffff08',
    );
    // The old package truncated an amount past u64 and encoded the remainder.
    expect(() => transfer(maxU64 + 1n)).toThrow(RangeError);
  });

  it('expands entry-point globs with the patched typedoc on minimatch 11', () => {
    // typedoc 0.26 walks directories with Minimatch#matchOne, which minimatch
    // 11 no longer exposes; .yarn/patches swaps in a partial match(). Without
    // the patch this throws "mini.matchOne is not a function".
    const typedocEntry = requireFromTest.resolve('typedoc');
    const fromTypedoc = createRequire(typedocEntry);
    const { version } = fromTypedoc('minimatch/package.json');
    expect(
      atLeast(version, PATCHED_FLOORS.minimatch[11]),
      `minimatch@${version}`,
    ).toBe(true);

    const { glob } = requireFromTest(
      join(dirname(typedocEntry), 'lib/utils/fs.js'),
    );
    const packageRoot = join(__dirname, '../../../..');
    const found: string[] = glob(
      join(packageRoot, 'src/**/validation/*Security.test.ts'),
      packageRoot,
    );
    expect(found).toContain(
      join(__dirname, 'transitiveDependencySecurity.test.ts'),
    );
  });

  it('locks no minimatch 9 or 10', () => {
    // Every consumer, typedoc included, is resolved to minimatch 11.
    const old = lockedVersions('minimatch').filter((version) =>
      ['9', '10'].includes(version.split('.')[0]),
    );
    expect(old).toEqual([]);
  });

  it('locks no react-router 6 or its @remix-run/router core', () => {
    // The fix for the 6.x advisories is the 7.x line, so 6.x must not return.
    expect(lockedVersions('@remix-run/router')).toEqual([]);
    for (const name of ['react-router', 'react-router-dom']) {
      for (const version of lockedVersions(name)) {
        expect(Number(version.split('.')[0]), `${name}@${version}`).toBe(7);
      }
    }
  });

  it('loads yaml documents', () => {
    const { parse } = requireFromTest('yaml');
    expect(parse('a:\n  - 1\n  - two\n')).toEqual({ a: [1, 'two'] });
  });
});
