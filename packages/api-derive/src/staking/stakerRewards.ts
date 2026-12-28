// Copyright 2017-2026 @polkadot/api-derive authors & contributors
// SPDX-License-Identifier: Apache-2.0

import type { Observable } from 'rxjs';
import type { u32, Vec } from '@polkadot/types';
import type { AccountId, EraIndex } from '@polkadot/types/interfaces';
import type { PalletStakingStakingLedger, SpStakingExposure, SpStakingExposurePage } from '@polkadot/types/lookup';
import type { BN } from '@polkadot/util';
import type { DeriveApi, DeriveEraPoints, DeriveEraPrefs, DeriveEraRewards, DeriveEraValPoints, DeriveEraValPrefs, DeriveStakerExposure, DeriveStakerReward, DeriveStakerRewardValidator } from '../types.js';
import type { DeriveEraValidatorPages, DeriveStakingQuery } from './types.js';

import { combineLatest, map, of, switchMap } from 'rxjs';

import { BN_BILLION, BN_ZERO, objectSpread } from '@polkadot/util';

import { firstMemo, memo } from '../util/index.js';

type ErasResult = [DeriveEraPoints[], DeriveEraPrefs[], DeriveEraRewards[]];

// the eras a ledger records as claimed - chains from before paged rewards keep them
// here rather than in staking.claimedRewards
function ledgerClaimedRewards (ledger?: PalletStakingStakingLedger): u32[] {
  return (ledger
    ? (
      ledger.legacyClaimedRewards ||
    (ledger as PalletStakingStakingLedger & { claimedRewards: Vec<u32> }).claimedRewards
    )?.toArray()
    : [] as unknown as Vec<u32>) as u32[];
}

// handle compatibility between generations of structures
function extractCompatRewards (claimedRewardsEras: Vec<u32>, ledger?: PalletStakingStakingLedger): u32[] {
  return (claimedRewardsEras.toArray() || []).concat(ledgerClaimedRewards(ledger));
}

// What a validator still gets from its unpaid pages. Each page pays a part of the commission, by
// the stake of the page. pallet-staking pays the reward on the own stake with the first page,
// pallet-staking-async (the one with the incentive budget) splits it like the commission.
function unpaidValidatorReward (api: DeriveApi, ownReward: BN, commission: BN, { own, total }: SpStakingExposure, pages: SpStakingExposurePage[], paidPages: u32[]): BN {
  const paid = paidPages.map((p) => p.toNumber());
  const isFirstPaid = paid.includes(0);
  // the own stake counts for the first page
  const unpaidStake = pages.reduce<BN>((all, { pageTotal }, page) =>
    paid.includes(page)
      ? all
      : all.add(pageTotal.unwrap()), isFirstPaid ? BN_ZERO : own.unwrap());

  return api.query.staking['erasValidatorIncentiveBudget']
    ? ownReward.add(commission).mul(unpaidStake).div(total.unwrap())
    : commission.mul(unpaidStake).div(total.unwrap()).add(isFirstPaid ? BN_ZERO : ownReward);
}

function parseRewards (api: DeriveApi, stashId: AccountId, [erasPoints, erasPrefs, erasRewards]: ErasResult, exposures: DeriveStakerExposure[], claimedRewardsEras: Vec<u32>, claimedRewardsPages?: Record<string, u32[]>): DeriveStakerReward[] {
  return exposures.map(({ era, isEmpty, isValidator, nominating, pages, validators: eraValidators }): DeriveStakerReward => {
    const { eraPoints, validators: allValPoints } = erasPoints.find((p) => p.era.eq(era)) || { eraPoints: BN_ZERO, validators: {} as DeriveEraValPoints };
    const { eraReward } = erasRewards.find((r) => r.era.eq(era)) || { eraReward: api.registry.createType('Balance') };
    const { validators: allValPrefs } = erasPrefs.find((p) => p.era.eq(era)) || { validators: {} as DeriveEraValPrefs };
    const validators: Record<string, DeriveStakerRewardValidator> = {};
    const stakerId = stashId.toString();

    Object.entries(eraValidators).forEach(([validatorId, exposure]): void => {
      const valPoints = allValPoints[validatorId] || BN_ZERO;
      const valComm = allValPrefs[validatorId]?.commission.unwrap() || BN_ZERO;
      const expTotal = (exposure as SpStakingExposure).total
        ? (exposure as SpStakingExposure).total?.unwrap()
        : (exposure as SpStakingExposurePage).pageTotal
          ? (exposure as SpStakingExposurePage).pageTotal?.unwrap()
          : BN_ZERO;
      let avail = BN_ZERO;
      let value: BN | undefined;

      if (!(expTotal.isZero() || valPoints.isZero() || eraPoints.isZero())) {
        avail = eraReward.mul(valPoints).div(eraPoints);

        const valCut = valComm.mul(avail).div(BN_BILLION);
        let staked: BN;

        if (validatorId === stakerId) {
          if ((exposure as SpStakingExposure).own) {
            staked = (exposure as SpStakingExposure).own.unwrap();
          } else {
            const expAccount = exposure.others.find(({ who }) => who.eq(validatorId));

            staked = expAccount
              ? expAccount.value.unwrap()
              : BN_ZERO;
          }
        } else {
          const stakerExp = exposure.others.find(({ who }) => who.eq(stashId));

          staked = stakerExp
            ? stakerExp.value.unwrap()
            : BN_ZERO;
        }

        value = avail.sub(valCut).imul(staked).div(expTotal);

        if (validatorId === stakerId) {
          const paidPages = claimedRewardsPages?.[era.toString()];

          value = paidPages && pages
            ? unpaidValidatorReward(api, value, valCut, exposure as SpStakingExposure, pages[validatorId], paidPages)
            : value.iadd(valCut);
        }
      }

      validators[validatorId] = {
        total: api.registry.createType('Balance', avail),
        value: api.registry.createType('Balance', value)
      };
    });

    return {
      era,
      eraReward,
      // Only meaningful on the withActive path. Otherwise filterRewards drops any era the
      // stash itself has claimed and recomputes this from the validators that still owe it.
      isClaimed: claimedRewardsEras.some((c) => c.eq(era)),
      isEmpty,
      isValidator,
      nominating,
      validators
    };
  });
}

function allUniqValidators (exposures: DeriveStakerExposure[][]): [string[], string[][]] {
  return exposures.reduce(([all, perStash]: [string[], string[][]], exposures) => {
    const uniq: string[] = [];

    perStash.push(uniq);
    exposures.forEach(({ validators }) =>
      Object.keys(validators).forEach((validatorId): void => {
        if (!uniq.includes(validatorId)) {
          uniq.push(validatorId);

          if (!all.includes(validatorId)) {
            all.push(validatorId);
          }
        }
      })
    );

    return [all, perStash];
  }, [[], []]);
}

function removeClaimed (validators: string[], queryValidators: DeriveStakingQuery[], reward: DeriveStakerReward, stashId: AccountId, pages?: DeriveEraValidatorPages): void {
  const rm: string[] = [];

  Object.keys(reward.validators).forEach((validatorId): void => {
    const index = validators.indexOf(validatorId);

    if (index !== -1) {
      const info = queryValidators[index];
      // a validator is done with the era once every page has been paid out, which is what
      // claimedRewardsEras reflects - fall back to the ledger for pre-paged-rewards chains
      const isEraPaid = info.claimedRewardsEras?.toArray().some((e) => reward.era?.eq(e)) ||
        ledgerClaimedRewards(info.stakingLedger).some((e) => reward.era?.eq(e));
      // a nominator is done with the era once the page it is on has been paid out
      const isPagePaid = info.claimedRewardsPages?.[reward.era.toString()]?.some((page) =>
        pages?.[validatorId]?.[page.toNumber()]?.others.some(({ who }) => who.eq(stashId))
      );

      if (isEraPaid || isPagePaid) {
        rm.push(validatorId);
      }
    }
  });

  rm.forEach((validatorId): void => {
    delete reward.validators[validatorId];
  });
}

function filterRewards (eras: EraIndex[], valInfo: [string, DeriveStakingQuery][], { claimedRewardsEras, exposures, rewards, stakingLedger, stashId }: { rewards: DeriveStakerReward[]; stakingLedger: PalletStakingStakingLedger, claimedRewardsEras: Vec<u32>, exposures: DeriveStakerExposure[], stashId: AccountId }): DeriveStakerReward[] {
  const filter = eras.filter((e) => !extractCompatRewards(claimedRewardsEras, stakingLedger).some((s) => s?.eq(e)));
  const validators = valInfo.map(([v]) => v);
  const queryValidators = valInfo.map(([, q]) => q);

  return rewards
    .filter(({ isEmpty }) => !isEmpty)
    .filter((reward): boolean => {
      if (!filter.some((e) => reward.era.eq(e))) {
        return false;
      }

      removeClaimed(validators, queryValidators, reward, stashId, exposures.find(({ era }) => era.eq(reward.era))?.pages);

      return true;
    })
    .filter(({ validators }) => Object.keys(validators).length !== 0)
    .map((reward) =>
      objectSpread({}, reward, {
        // removeClaimed has dropped every validator that paid the era and the filter above
        // removed any reward left with none, so whatever reaches here is still owed
        isClaimed: false,
        nominators: reward.nominating.filter((n) => reward.validators[n.validatorId])
      })
    );
}

export function _stakerRewardsEras (instanceId: string, api: DeriveApi): (eras: EraIndex[], withActive?: boolean) => Observable<ErasResult> {
  return memo(instanceId, (eras: EraIndex[], withActive = false): Observable<ErasResult> =>
    combineLatest([
      api.derive.staking._erasPoints(eras, withActive),
      api.derive.staking._erasPrefs(eras, withActive),
      api.derive.staking._erasRewards(eras, withActive)
    ])
  );
}

export function _stakerRewards (instanceId: string, api: DeriveApi): (accountIds: (Uint8Array | string)[], eras: EraIndex[], withActive?: boolean) => Observable<DeriveStakerReward[][]> {
  return memo(instanceId, (accountIds: (Uint8Array | string)[], eras: EraIndex[], withActive = false): Observable<DeriveStakerReward[][]> => {
    // Ensures that when number or string types are passed in they are sanitized
    // Ref: https://github.com/polkadot-js/api/issues/5910
    const sanitizedEras: EraIndex[] = eras.map((e) => typeof e === 'number' || typeof e === 'string' ? api.registry.createType('u32', e) : e);
    const stakerIds = accountIds.map((a) => api.registry.createType('AccountId', a).toString());

    return combineLatest([
      api.derive.staking._stakerExposures(accountIds, sanitizedEras, withActive),
      api.derive.staking._stakerRewardsEras(sanitizedEras, withActive)
    ]).pipe(
      switchMap(([exposures, erasResult]): Observable<DeriveStakerReward[][]> => {
        const [allValidators, stashValidators] = allUniqValidators(exposures);
        // one read with one record for each account, so all claims are of the same state
        const queryIds = [...new Set(withActive ? stakerIds : [...stakerIds, ...allValidators])];

        return api.derive.staking.queryMulti(queryIds, { withClaimedRewardsEras: true, withLedger: true }).pipe(
          map((allQueries): DeriveStakerReward[][] => {
            const queries = Object.fromEntries(allQueries.map((q) => [q.accountId.toString(), q]));

            return stakerIds.map((stakerId, index): DeriveStakerReward[] => {
              const { claimedRewardsEras, claimedRewardsPages, stakingLedger, stashId } = queries[stakerId];

              if (!stashId || (!stakingLedger && !claimedRewardsEras)) {
                return [];
              }

              // withActive lists the paid eras too, so there the amounts are those of the whole era
              const rewards = parseRewards(api, stashId, erasResult, exposures[index], claimedRewardsEras, withActive ? undefined : claimedRewardsPages);

              return withActive
                ? rewards
                : filterRewards(
                  eras,
                  stashValidators[index].map((v): [string, DeriveStakingQuery] => [v, queries[v]]),
                  { claimedRewardsEras, exposures: exposures[index], rewards, stakingLedger, stashId }
                );
            });
          })
        );
      })
    );
  }
  );
}

/**
 * @name stakerRewards
 * @description Staking rewards history for a given staker.
 * @param { Uint8Array | string } accountId The stakers AccountId.
 * @param { boolean } withActive Whether to include the active era.
 * @example
 * ```javascript
 * const rewards = await api.derive.staking.stakerRewards(
 *   ALICE, //Alice accountId
 *   false
 * );
 * ```
 */
export const stakerRewards = /*#__PURE__*/ firstMemo(
  (api: DeriveApi, accountId: Uint8Array | string, withActive?: boolean) =>
    api.derive.staking.erasHistoric(withActive).pipe(
      switchMap((eras) => api.derive.staking._stakerRewards([accountId], eras, withActive))
    )
);

/**
 * @name stakerRewardsMultiEras
 * @description Staking rewards for multiple stakers over specific eras.
 * @param { Uint8Array | string } accountIds List of stakers identified by their AccountId.
 * @param { EraIndex[] } eras Eras for which to retrieve the data.
 * @example
 * ```javascript
 * const rewards = await api.derive.staking.stakerRewardsMultiEras(
 *   [ALICE, BOB, CHARLIER], //accountIds
 *   [100,101]  //eras
 * );
 * ```
 */
export function stakerRewardsMultiEras (instanceId: string, api: DeriveApi): (accountIds: (Uint8Array | string)[], eras: EraIndex[]) => Observable<DeriveStakerReward[][]> {
  return memo(instanceId, (accountIds: (Uint8Array | string)[], eras: EraIndex[]): Observable<DeriveStakerReward[][]> =>
    accountIds.length && eras.length
      ? api.derive.staking._stakerRewards(accountIds, eras, false)
      : of([])
  );
}

/**
 * @name stakerRewardsMulti
 * @description Staking rewards for multiple stakers.
 * @param { Uint8Array | string } accountIds List of stakers identified by their AccountId.
 * @param { boolean } withActive Whether to include the active era.
 * @example
 * ```javascript
 * const rewards = await api.derive.staking.stakerRewardsMulti(
 *   [ALICE, BOB, CHARLIER], //accountIds
 *   true
 * );
 * ```
 */
export function stakerRewardsMulti (instanceId: string, api: DeriveApi): (accountIds: (Uint8Array | string)[], withActive?: boolean) => Observable<DeriveStakerReward[][]> {
  return memo(instanceId, (accountIds: (Uint8Array | string)[], withActive = false): Observable<DeriveStakerReward[][]> =>
    api.derive.staking.erasHistoric(withActive).pipe(
      switchMap((eras) => api.derive.staking.stakerRewardsMultiEras(accountIds, eras))
    )
  );
}
