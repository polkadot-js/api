// Copyright 2017-2026 @polkadot/types-codec authors & contributors
// SPDX-License-Identifier: Apache-2.0

import { isObject } from '@polkadot/util';

function compareSetArray (a: Set<unknown>, b: unknown[], hasValue: (value: unknown) => boolean): boolean {
  // equal number of entries and each entry in the array should match
  return (a.size === b.length) && !b.some((e) => !hasValue(e));
}

// NOTE These are used internally and when comparing objects, we expect that
// when the second is an Set<string, Codec> that the first has to be as well
export function compareSet (a: Set<unknown>, b?: unknown, hasValue = (value: unknown): boolean => a.has(value)): boolean {
  if (Array.isArray(b)) {
    return compareSetArray(a, b, hasValue);
  } else if (b instanceof Set) {
    return compareSetArray(a, [...b.values()], hasValue);
  } else if (isObject(b)) {
    return compareSetArray(a, Object.values(b), hasValue);
  }

  return false;
}
