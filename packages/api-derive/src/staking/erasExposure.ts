// Copyright 2017-2026 @polkadot/api-derive authors & contributors
// SPDX-License-Identifier: Apache-2.0

import type { Observable } from 'rxjs';
import type { Option, StorageKey, u32 } from '@polkadot/types';
import type { AccountId, AccountId32, EraIndex } from '@polkadot/types/interfaces';
import type { SpStakingExposure, SpStakingExposurePage, SpStakingPagedExposureMetadata } from '@polkadot/types/lookup';
import type { DeriveApi, DeriveEraExposurePaged, DeriveEraNominatorExposure, DeriveEraValidatorExposure, DeriveEraValidatorExposurePaged, DeriveEraValidatorPages } from '../types.js';

import { combineLatest, map, of } from 'rxjs';

import { stringify } from '@polkadot/util';

import { memo } from '../util/index.js';
import { getEraCache, setEraCache } from './cache.js';
import { combineEras, erasHistoricApply, singleEra } from './util.js';

type KeysAndExposures = [StorageKey<[EraIndex, AccountId]>, SpStakingExposure][];
type KeysAndExposuresPaged = [StorageKey<[u32, AccountId32, u32]>, Option<SpStakingExposurePage>][];
type KeysAndOverviews = [StorageKey<[u32, AccountId32]>, Option<SpStakingPagedExposureMetadata>][];

const CACHE_KEY = 'eraExposure';

function mapStakersClipped (era: EraIndex, stakers: KeysAndExposures): DeriveEraExposurePaged {
  const nominators: DeriveEraNominatorExposure = {};
  const validators: DeriveEraValidatorExposure = {};

  stakers.forEach(([key, exposure]): void => {
    const validatorId = key.args[1].toString();

    validators[validatorId] = exposure;

    exposure.others.forEach(({ who }, validatorIndex): void => {
      const nominatorId = who.toString();

      nominators[nominatorId] = nominators[nominatorId] || [];
      nominators[nominatorId].push({ validatorId, validatorIndex });
    });
  });

  return { era, nominators, validators };
}

// One entry for all pages of a validator: the fields of a page, followed by those that only the
// overview has
function joinPages (api: DeriveApi, { own, total }: SpStakingPagedExposureMetadata, pages: SpStakingExposurePage[]): SpStakingExposurePage & SpStakingExposure {
  const type = stringify({
    pageTotal: 'Compact<u128>',
    // Type names are up to the metadata of the chain, so this one is read from a page. While the
    // chain prunes an old era, the first pages can be gone already.
    // eslint-disable-next-line sort-keys
    others: pages.find((page) => page)?.others.toRawType() || 'Vec<Null>',
    own: 'Compact<u128>',
    total: 'Compact<u128>'
  });

  return api.registry.createType<SpStakingExposurePage & SpStakingExposure>(type, {
    others: pages.flatMap(({ others }) => others),
    own,
    pageTotal: total.unwrap().sub(own.unwrap()),
    total
  });
}

function mapStakersPaged (api: DeriveApi, era: EraIndex, stakers: KeysAndExposuresPaged, overviews: KeysAndOverviews): DeriveEraExposurePaged {
  const nominators: DeriveEraNominatorExposure = {};
  const pages: DeriveEraValidatorPages = {};
  const validators: DeriveEraValidatorExposurePaged = {};

  stakers.forEach(([key, exposureOpt]): void => {
    if (exposureOpt.isSome) {
      const validatorId = key.args[1].toString();

      pages[validatorId] = pages[validatorId] || [];
      pages[validatorId][key.args[2].toNumber()] = exposureOpt.unwrap();
    }
  });

  overviews.forEach(([key, overviewOpt]): void => {
    if (overviewOpt.isSome) {
      const validatorId = key.args[1].toString();

      pages[validatorId] = pages[validatorId] || [];

      const exposure = joinPages(api, overviewOpt.unwrap(), pages[validatorId]);

      validators[validatorId] = exposure;

      exposure.others.forEach(({ who }, validatorIndex): void => {
        const nominatorId = who.toString();

        nominators[nominatorId] = nominators[nominatorId] || [];
        nominators[nominatorId].push({ validatorId, validatorIndex });
      });
    }
  });

  return { era, nominators, pages, validators };
}

/**
 * erasStakersClipped will be deprecated and replaced with erasStakersPaged. Therefore support is given for both
 * storage queries until erasStakersClipped has been completely out of use.
 */
export function _eraExposure (instanceId: string, api: DeriveApi): (era: EraIndex, withActive?: boolean) => Observable<DeriveEraExposurePaged> {
  return memo(instanceId, (era: EraIndex, withActive = false): Observable<DeriveEraExposurePaged> => {
    const [cacheKey, cached] = getEraCache<DeriveEraExposurePaged>(CACHE_KEY, era, withActive);

    return cached
      ? of(cached)
      : api.query.staking.erasStakersPaged
        ? combineLatest([
          api.query.staking.erasStakersPaged.entries<Option<SpStakingExposurePage>>(era),
          api.query.staking.erasStakersOverview.entries(era)
        ]).pipe(
          map(([stakers, overviews]) => setEraCache(cacheKey, withActive, mapStakersPaged(api, era, stakers, overviews)))
        )
        : api.query.staking.erasStakersClipped.entries(era).pipe(
          map((r) => setEraCache(cacheKey, withActive, mapStakersClipped(era, r)))
        );
  });
}

/**
 * @name eraExposure
 * @description Retrieves the staking exposure (nominators and total stake) for a specific era.
 * @param {EraIndex} eras The staking era to query.
 * @example
 * ```javascript
 * const era = api.createType("EraIndex", 1000);
 * const exposure = await api.derive.staking.eraExposure(era);
 * ```
 */
export const eraExposure = /*#__PURE__*/ singleEra('_eraExposure');
export const _erasExposure = /*#__PURE__*/ combineEras('_eraExposure');
/**
 * @name erasExposure
 * @description Retrieves staking exposure details for multiple past eras.
 * @param {boolean} withActive? (Optional) Whether to include the active era in the result.
 * @example
 * ```javascript
 * const exposure = await api.derive.staking.erasExposure(true);
 * ```
 */
export const erasExposure = /*#__PURE__*/ erasHistoricApply('_erasExposure');
