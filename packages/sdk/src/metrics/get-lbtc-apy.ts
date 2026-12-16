import axios from 'axios';
import BigNumber from 'bignumber.js';

import { getApiConfig } from '../common/api-config';
import { IEnvParam } from '../common/parameters';

type EstimatedApyResponse = { lbtc_estimated_apy: number };
export type LbtcEstimatedApy = {
  /**
   * The estimated APY for LBTC based on the specified partner context.
   *
   * This value reflects a projected annual percentage yield that may vary
   * depending on the `partnerId`, taking into account potential partner-specific
   * incentives, compounding assumptions, or estimated future rewards.
   */
  estimatedApy: BigNumber;
};

/** Returns the estimated APY for LBTC. */
export async function getEstimatedApy({
  partnerId,
  env,
}: { partnerId?: string } & IEnvParam) {
  const { baseApiUrl } = getApiConfig(env);

  const url = `${baseApiUrl}/api/v1/analytics/estimated-apy?partner_id=${partnerId || ''}`;
  const { data } = await axios.get<EstimatedApyResponse>(url);

  const apy: LbtcEstimatedApy = {
    estimatedApy: BigNumber(data.lbtc_estimated_apy),
  };

  return apy;
}
