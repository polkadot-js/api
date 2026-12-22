// Copyright 2017-2026 @polkadot/types-codec authors & contributors
// SPDX-License-Identifier: Apache-2.0

import { isObject } from '@polkadot/util';

function compareSetArray (a: Set<unknown>, b: any[]): boolean {
  if (a.size !== b.length) {
    return false;
  }

  const seen = new Set<unknown>();

  for (let i = 0; i < b.length; i++) {
    const e = b[i];

    if (!a.has(e) || seen.has(e)) {
      return false;
    }

    seen.add(e);
  }

  return true;
}

// NOTE These are used internally and when comparing objects, we expect that
// when the second is an Set<string, Codec> that the first has to be as well
export function compareSet (a: Set<unknown>, b?: unknown): boolean {
  if (Array.isArray(b)) {
    return compareSetArray(a, b);
  } else if (b instanceof Set) {
    return compareSetArray(a, [...b.values()]);
  } else if (isObject(b)) {
    return compareSetArray(a, Object.values(b));
  }

  return false;
}
