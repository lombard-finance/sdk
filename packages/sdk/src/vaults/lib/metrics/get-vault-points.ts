import { Address } from 'viem';

export type GetEarnPointsParameters = {
  /** The account address. */
  account: Address;
};

export type EarnPoints = {
  totalPoints: number;
  pointsBreakdown: Record<string, number>;
};

export const EARN_POINTS_RETIRED_MESSAGE =
  'getEarnPoints is no longer supported: the vault points API was retired.';

/**
 * Gets the points earned by specified account in the DeFi vault.
 *
 * @deprecated The points API behind this function was retired and rejects
 * every request. It now throws without making a network call, and will be
 * removed in the next major version.
 */
export async function getEarnPoints(
  _params: GetEarnPointsParameters,
): Promise<EarnPoints> {
  throw new Error(EARN_POINTS_RETIRED_MESSAGE);
}
