// Copyright 2017-2026 @polkadot/api-derive authors & contributors
// SPDX-License-Identifier: Apache-2.0

/// <reference types="@polkadot/dev-test/globals.d.ts" />

import type { ApiPromise } from '@polkadot/api';
import type { DeriveApi, DeriveEraExposurePaged } from '../types.js';

import { firstValueFrom, of } from 'rxjs';

import { createApiWithAugmentations } from '../test/helpers.js';
import { _eraExposure } from './erasExposure.js';

const VALIDATOR = '5DAAnrj7VHTznn2AWBemMuyBwZWs6FNFjdyVXUeYum3PTXFy';
const ALICE = '5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY';
const BOB = '5FHneW46xGXgs5mUiveU4sbTyGBzmstUspZC92UhjJM694ty';

type Row = [page: number, nominators: Record<string, number>];

describe('staking _eraExposure', () => {
  let api: ApiPromise;

  beforeAll(() => {
    api = createApiWithAugmentations();
  });

  // `rows` are the pages in the order that storage returns them, the own stake is always 20
  function exposureOf (rows: Row[], total: number): Promise<DeriveEraExposurePaged> {
    const era = api.registry.createType('EraIndex', 100);
    const validator = api.registry.createType('AccountId', VALIDATOR);

    return firstValueFrom(_eraExposure('', {
      query: {
        staking: {
          erasStakersOverview: { entries: () => of([[{ args: [era, validator] }, api.registry.createType('Option<SpStakingPagedExposureMetadata>', { own: 20, pageCount: rows.length, total })]]) },
          erasStakersPaged: {
            entries: () => of(rows.map(([page, nominators]) => [
              { args: [era, validator, api.registry.createType('u32', page)] },
              api.registry.createType('Option<SpStakingExposurePage>', {
                others: Object.entries(nominators).map(([who, value]) => ({ value, who })),
                pageTotal: Object.values(nominators).reduce((all, value) => all + value, 0)
              })
            ]))
          }
        }
      },
      registry: api.registry
    } as unknown as DeriveApi)(era));
  }

  it('joins the pages of a validator by page number', async () => {
    // storage is ordered by the hash of the page number, so page 1 can come first
    const { nominators, pages, validators } = await exposureOf([[1, { [BOB]: 50 }], [0, { [ALICE]: 30 }]], 100);

    expect(validators[VALIDATOR].toJSON()).toEqual({
      others: [{ value: 30, who: ALICE }, { value: 50, who: BOB }],
      own: 20,
      pageTotal: 80,
      total: 100
    });
    expect(nominators).toEqual({
      [ALICE]: [{ validatorId: VALIDATOR, validatorIndex: 0 }],
      [BOB]: [{ validatorId: VALIDATOR, validatorIndex: 1 }]
    });
    expect(pages?.[VALIDATOR].map(({ pageTotal }) => pageTotal.toNumber())).toEqual([30, 50]);
  });

  it('lists a validator that has no nominators', async () => {
    const { nominators, pages, validators } = await exposureOf([], 20);

    expect(validators[VALIDATOR].toJSON()).toEqual({ others: [], own: 20, pageTotal: 0, total: 20 });
    expect(nominators).toEqual({});
    expect(pages).toEqual({ [VALIDATOR]: [] });
  });
});
