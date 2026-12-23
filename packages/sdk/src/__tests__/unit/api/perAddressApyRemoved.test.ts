/**
 * The per-address APY and additional rewards readers are gone from the public
 * API.
 *
 * They read `/api/v1/analytics/{address}/apy` and
 * `/api/v1/analytics/{address}/additional-rewards`, which return placeholder
 * figures rather than values computed for the address. This pins the removal
 * on both entry points that exported them, so they are not re-exported by
 * accident, and keeps `getEstimatedApy` in place as the APY reader.
 */

import { describe, expect, it } from 'vitest';

import * as metricsEntry from '../../../entries/metrics';
import * as root from '../../../index';

const REMOVED = ['getApy', 'getAdditionalRewards'] as const;

describe('per-address APY and additional rewards readers', () => {
  it.each(REMOVED)('%s is not exported from the package root', (name) => {
    expect(root).not.toHaveProperty(name);
  });

  it.each(REMOVED)('%s is not exported from the metrics entry', (name) => {
    expect(metricsEntry).not.toHaveProperty(name);
  });

  it('getEstimatedApy is still exported from both entries', () => {
    expect(root).toHaveProperty('getEstimatedApy');
    expect(metricsEntry).toHaveProperty('getEstimatedApy');
  });
});
