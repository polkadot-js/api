// Copyright 2017-2026 @polkadot/types-codec authors & contributors
// SPDX-License-Identifier: Apache-2.0

import type { Codec, CodecClass, Registry } from '../types/index.js';

import { isFunction, u8aToHex } from '@polkadot/util';

export function hasEq (o: unknown): o is { eq: (other: unknown) => boolean } {
  return isFunction((o as { eq: unknown }).eq);
}

/**
 * @internal
 *
 * Codec keys are objects, so Map.get & Set.has only find the exact same instance. This
 * creates a lookup that finds keys by value, from either a Codec or a raw value. Each key
 * is only returned once, i.e. duplicates in the values we compare to don't match again.
 */
export function createKeyLookup <K extends Codec> (registry: Registry, Type: CodecClass<K>, keys: Iterable<K>): (value: unknown) => K | undefined {
  const lookup = new Map<string, K>();

  for (const key of keys) {
    lookup.set(u8aToHex(key.toU8a()), key);
  }

  return (value: unknown): K | undefined => {
    const isType = value instanceof Type;
    const hex = u8aToHex((isType ? value : new Type(registry, value)).toU8a());
    const key = lookup.get(hex);

    // raw values could be incomplete with defaults filled in, so check these against the input
    if (!key || !(isType || key.eq(value))) {
      return undefined;
    }

    lookup.delete(hex);

    return key;
  };
}
