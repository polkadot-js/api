// Copyright 2017-2026 @polkadot/api-derive authors & contributors
// SPDX-License-Identifier: Apache-2.0

/// <reference types="@polkadot/dev-test/globals.d.ts" />

import type { ApiPromise } from '@polkadot/api';
import type { DeriveApi, DeriveEraExposureNominating, DeriveStakerReward } from '../types.js';

import { BehaviorSubject, firstValueFrom, of } from 'rxjs';

import { createApiWithAugmentations } from '../test/helpers.js';
import { _eraExposure, _erasExposure } from './erasExposure.js';
import { queryMulti } from './query.js';
import { _stakerExposures } from './stakerExposure.js';
import { _stakerRewards } from './stakerRewards.js';

const NOMINATOR = '5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY';
const PAID = '5FHneW46xGXgs5mUiveU4sbTyGBzmstUspZC92UhjJM694ty';
const OWED = '5DAAnrj7VHTznn2AWBemMuyBwZWs6FNFjdyVXUeYum3PTXFy';
const ERA = 100;

// Both generations are live across the chains we support, so every case runs against each.
//  - paged:  staking.claimedRewards records the paid eras (surfaced as claimedRewardsEras)
//            and exposure is SpStakingExposurePage
//  - legacy: claimedRewardsEras is always empty, the paid eras live on the validator's
//            ledger.legacyClaimedRewards, and exposure is SpStakingExposure
const GENERATIONS = ['paged', 'legacy'] as const;

type Generation = typeof GENERATIONS[number];

describe('staking _stakerRewards', () => {
  let api: ApiPromise;

  beforeAll(() => {
    api = createApiWithAugmentations();
  });

  function exposureFor (generation: Generation) {
    const others = [{ value: 1_000_000, who: NOMINATOR }];

    return generation === 'paged'
      ? api.registry.createType('SpStakingExposurePage', { others, pageTotal: 6_000_000 })
      : api.registry.createType('Exposure', { others, own: 5_000_000, total: 6_000_000 });
  }

  // `backing` is who the nominator backs in ERA, `paid` is who has fully paid it out
  function mockApi (generation: Generation, backing: string[], paid: string[]): DeriveApi {
    const era = api.registry.createType('EraIndex', ERA);

    return {
      derive: {
        staking: {
          _stakerExposures: () => of([[{
            era,
            isEmpty: false,
            isValidator: false,
            nominating: backing.map((validatorId) => ({ validatorId, validatorIndex: 0 })),
            validators: Object.fromEntries(backing.map((v) => [v, exposureFor(generation)]))
          }]]),
          // the era amounts are nominal - nothing here asserts a computed reward, they only
          // need to be non-zero so parseRewards does not treat the era as empty
          _stakerRewardsEras: () => of([
            [{ era, eraPoints: api.registry.createType('u32', 100), validators: Object.fromEntries(backing.map((v) => [v, api.registry.createType('u32', 50)])) }],
            [{ era, validators: Object.fromEntries(backing.map((v) => [v, { commission: api.registry.createType('Compact<Perbill>', 0) }])) }],
            [{ era, eraReward: api.registry.createType('Balance', 1_000_000) }]
          ]),
          queryMulti: (ids: (Uint8Array | string)[]) => of(ids.map((id) => {
            const accountId = api.registry.createType('AccountId', id);
            const address = accountId.toString();
            const isPaid = paid.includes(address);

            return {
              accountId,
              // a nominator never has claimed eras of its own, the validators carry them
              claimedRewardsEras: api.registry.createType('Vec<u32>', (generation === 'paged') && isPaid ? [ERA] : []),
              stakingLedger: api.registry.createType('PalletStakingStakingLedger', {
                active: 1,
                legacyClaimedRewards: (generation === 'legacy') && isPaid ? [ERA] : [],
                stash: address,
                total: 1
              }),
              stashId: accountId
            };
          }))
        }
      },
      registry: api.registry
    } as unknown as DeriveApi;
  }

  function rewardsFor (generation: Generation, backing: string[], paid: string[]): Promise<DeriveStakerReward[]> {
    return firstValueFrom(
      _stakerRewards('', mockApi(generation, backing, paid))([NOMINATOR], [api.registry.createType('EraIndex', ERA)], false)
    ).then(([rewards]) => rewards);
  }

  for (const generation of GENERATIONS) {
    describe(`${generation} rewards`, () => {
      it('keeps an era unclaimed while any backed validator still owes it', async () => {
        const rewards = await rewardsFor(generation, [PAID, OWED], [PAID]);

        expect(rewards).toHaveLength(1);
        expect(rewards[0].isClaimed).toBe(false);
      });

      it('does not depend on the order the validators are listed in', async () => {
        const rewards = await rewardsFor(generation, [OWED, PAID], [PAID]);

        expect(rewards).toHaveLength(1);
        expect(Object.keys(rewards[0].validators)).toEqual([OWED]);
      });

      it('drops the validators that have already paid, so only what is owed is reported', async () => {
        const rewards = await rewardsFor(generation, [PAID, OWED], [PAID]);
        // NOTE nominators is attached by filterRewards, it is not on DeriveStakerReward
        const { nominators } = rewards[0] as unknown as { nominators: DeriveEraExposureNominating[] };

        expect(Object.keys(rewards[0].validators)).toEqual([OWED]);
        expect(nominators.map(({ validatorId }) => validatorId)).toEqual([OWED]);
      });

      it('drops the era entirely once every backed validator has paid', async () => {
        const rewards = await rewardsFor(generation, [PAID, OWED], [PAID, OWED]);

        expect(rewards).toHaveLength(0);
      });

      it('reports the era when no validator has paid', async () => {
        const rewards = await rewardsFor(generation, [PAID, OWED], []);

        expect(rewards).toHaveLength(1);
        expect(Object.keys(rewards[0].validators).sort()).toEqual([PAID, OWED].sort());
      });
    });
  }
});

// These run on storage, since the amounts depend on how the exposure and the claims are read
describe('staking _stakerRewards amounts with paged exposure', () => {
  const ALICE = NOMINATOR;
  const BOB = PAID;
  const VALIDATOR = OWED;

  interface Staking {
    commission?: number;
    isAsync?: boolean;
    own: number;
    // the pages in the order that storage returns them
    pages: [page: number, nominators: Record<string, number>][];
    paid?: number[];
    // the paid pages at the time of the other subscription, where they differ
    paidBefore?: number[];
    withActive?: boolean;
  }

  let api: ApiPromise;

  beforeAll(() => {
    api = createApiWithAugmentations();
  });

  // The value for Alice, Bob and the validator, null when the era is not listed. The validator
  // has all the points of the era, for a reward of 1000.
  async function amountsFor ({ commission = 0, isAsync = false, own, pages, paid = [], paidBefore = paid, withActive = false }: Staking): Promise<(number | null)[]> {
    const era = api.registry.createType('EraIndex', ERA);
    const validator = api.registry.createType('AccountId', VALIDATOR);
    const sum = (nominators: Record<string, number>) => Object.values(nominators).reduce((all, value) => all + value, 0);
    let claimed = paidBefore;
    const mock = {
      consts: { staking: { historyDepth: api.registry.createType('u32', 84) } },
      derive: {
        session: { indexes: () => new BehaviorSubject({ activeEra: api.registry.createType('EraIndex', ERA + 1) }) },
        staking: {
          _stakerRewardsEras: () => of([
            [{ era, eraPoints: api.registry.createType('u32', 10), validators: { [VALIDATOR]: api.registry.createType('u32', 10) } }],
            [{ era, validators: { [VALIDATOR]: { commission: api.registry.createType('Compact<Perbill>', commission * 10_000_000) } } }],
            [{ era, eraReward: api.registry.createType('Balance', 1_000) }]
          ])
        }
      },
      query: {
        staking: {
          bonded: () => of(api.registry.createType('Option<AccountId>', null)),
          claimedRewards: {
            // storage has no entry before the first claim
            entries: () => of(claimed.length ? [[{ args: [era, validator] }, api.registry.createType('Vec<u32>', claimed)]] : [])
          },
          erasStakersOverview: {
            entries: () => of([[
              { args: [era, validator] },
              api.registry.createType('Option<SpStakingPagedExposureMetadata>', { own, pageCount: pages.length, total: pages.reduce((all, [, nominators]) => all + sum(nominators), own) })
            ]])
          },
          erasStakersPaged: {
            entries: () => of(pages.map(([page, nominators]) => [
              { args: [era, validator, api.registry.createType('u32', page)] },
              api.registry.createType('Option<SpStakingExposurePage>', { others: Object.entries(nominators).map(([who, value]) => ({ value, who })), pageTotal: sum(nominators) })
            ]))
          },
          ...(isAsync
            ? { erasValidatorIncentiveBudget: {} }
            : {}
          )
        }
      },
      registry: api.registry
    } as unknown as DeriveApi;

    Object.assign(mock.derive.staking, {
      _eraExposure: _eraExposure('', mock),
      _erasExposure: _erasExposure('', mock),
      _stakerExposures: _stakerExposures('', mock),
      queryMulti: queryMulti('', mock)
    });

    // somebody else already follows the validator, and queryMulti shares the answer it has
    const other = mock.derive.staking.queryMulti([VALIDATOR], { withClaimedRewardsEras: true, withLedger: true }).subscribe();

    claimed = paid;

    const rewards = await firstValueFrom(_stakerRewards('', mock)([ALICE, BOB, VALIDATOR], [era], withActive));

    other.unsubscribe();

    return rewards.map(([reward]) => reward?.validators[VALIDATOR]?.value.toNumber() ?? null);
  }

  it('shares the reward over every page, in whatever order storage returns them', async () => {
    expect(await amountsFor({ own: 20, pages: [[0, { [ALICE]: 30 }], [1, { [BOB]: 50 }]] })).toEqual([300, 500, 200]);
    expect(await amountsFor({ own: 20, pages: [[1, { [BOB]: 50 }], [0, { [ALICE]: 30 }]] })).toEqual([300, 500, 200]);
  });

  it('counts the own stake of a validator with one page', async () => {
    expect(await amountsFor({ own: 20, pages: [[0, { [ALICE]: 30, [BOB]: 50 }]] })).toEqual([300, 500, 200]);
  });

  it('lists a validator without nominators until it is paid', async () => {
    expect(await amountsFor({ own: 20, pages: [] })).toEqual([null, null, 1000]);
    expect(await amountsFor({ own: 20, pages: [], paid: [0] })).toEqual([null, null, null]);
  });

  // A commission of 10% leaves 900, so 270 for Alice on page 0, 540 for Bob on page 1 and 90 + 100
  // for the validator. Page 0 has 40% of the stake (own 10 and Alice 30), page 1 has 60%.
  describe('when a part of the pages is paid', () => {
    const staking: Staking = { commission: 10, own: 10, pages: [[1, { [BOB]: 60 }], [0, { [ALICE]: 30 }]] };

    it('has the whole amounts while no page is paid, and none once all are', async () => {
      expect(await amountsFor(staking)).toEqual([270, 540, 190]);
      expect(await amountsFor({ ...staking, paid: [0, 1] })).toEqual([null, null, null]);
    });

    it('only has what is unpaid on pallet-staking, where page 0 pays all of the own stake', async () => {
      expect(await amountsFor({ ...staking, paid: [0] })).toEqual([null, 540, 60]);
      expect(await amountsFor({ ...staking, paid: [1] })).toEqual([270, null, 90 + 40]);
    });

    it('only has what is unpaid on pallet-staking-async, where every page pays its part', async () => {
      expect(await amountsFor({ ...staking, isAsync: true, paid: [0] })).toEqual([null, 540, 114]);
      expect(await amountsFor({ ...staking, isAsync: true, paid: [1] })).toEqual([270, null, 76]);
    });

    it('does not use an older answer for the validator that another subscription holds', async () => {
      expect(await amountsFor({ ...staking, paid: [0, 1], paidBefore: [] })).toEqual([null, null, null]);
      expect(await amountsFor({ ...staking, paid: [0], paidBefore: [] })).toEqual([null, 540, 60]);
    });

    it('has the amounts of the whole era with the active era included', async () => {
      expect(await amountsFor({ ...staking, paid: [0], withActive: true })).toEqual([270, 540, 190]);
    });
  });
});
