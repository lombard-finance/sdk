/**
 * The vault points API was retired and rejects every request, so
 * getEarnPoints fails fast with a clear message instead of surfacing a raw
 * HTTP error from the network.
 */

import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { EXAMPLE_EVM_ADDRESS } from '../../../stories/constants';
import {
  EARN_POINTS_RETIRED_MESSAGE,
  getEarnPoints,
} from '../../../vaults/lib/metrics/get-vault-points';

describe('getEarnPoints', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('rejects with the retirement message', async () => {
    await expect(
      getEarnPoints({ account: EXAMPLE_EVM_ADDRESS }),
    ).rejects.toThrow(EARN_POINTS_RETIRED_MESSAGE);
  });

  it('makes no network call', async () => {
    const get = vi.spyOn(axios, 'get');

    await getEarnPoints({ account: EXAMPLE_EVM_ADDRESS }).catch(() => {});

    expect(get).not.toHaveBeenCalled();
  });
});
