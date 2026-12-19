// Copyright 2017-2026 @polkadot/rpc-core authors & contributors
// SPDX-License-Identifier: Apache-2.0

/// <reference types="@polkadot/dev-test/globals.d.ts" />

import type { RpcInterface } from './types/index.js';

import { firstValueFrom } from 'rxjs';

import { createTestPairs } from '@polkadot/keyring/testingPairs';
import { MockProvider } from '@polkadot/rpc-provider/mock';
import { TypeRegistry } from '@polkadot/types/create';
import { u8aToHex } from '@polkadot/util';

import { RpcCore } from './index.js';

describe('Cached Observables', (): void => {
  const registry = new TypeRegistry();
  let rpc: RpcCore & RpcInterface;
  let provider: MockProvider;
  const keyring = createTestPairs();

  beforeEach((): void => {
    provider = new MockProvider(registry);
    rpc = new RpcCore('123', registry, { provider }) as (RpcCore & RpcInterface);
  });

  afterEach(async () => {
    await provider.disconnect();
  });

  describe('Historical block registries', (): void => {
    const historicalRegistry = new TypeRegistry();
    const blockHash = (block: number): string => `0x${block.toString(16).padStart(64, '0')}`;
    const read = (hash: string, count = 1) => firstValueFrom(rpc.state.getKeysPaged('0x1234', count, undefined, hash));

    it('shares concurrent lookups and reuses resolved registries for the same block', async (): Promise<void> => {
      const lookup = jest.fn(() => Promise.resolve({ registry: historicalRegistry }));
      const hash = blockHash(1);

      rpc.setRegistrySwap(lookup);

      const results = await Promise.all([
        read(hash),
        read(hash, 2)
      ]);

      expect(results[0].registry).toBe(historicalRegistry);
      expect(results[1].registry).toBe(historicalRegistry);
      expect((await read(hash, 3)).registry).toBe(historicalRegistry);
      expect(lookup).toHaveBeenCalledTimes(1);
    });

    it('evicts old block hashes and loads the correct registry when they are requested again', async (): Promise<void> => {
      const oldestHash = blockHash(1);
      const lookup = jest.fn((hash: Uint8Array) => Promise.resolve({
        registry: u8aToHex(hash) === oldestHash ? historicalRegistry : registry
      }));

      rpc.setRegistrySwap(lookup);

      for (let block = 1; block <= 257; block++) {
        await read(blockHash(block));
      }

      expect((await read(blockHash(257), 2)).registry).toBe(registry);
      expect(lookup).toHaveBeenCalledTimes(257);
      expect((await read(oldestHash, 2)).registry).toBe(historicalRegistry);
      expect(lookup).toHaveBeenCalledTimes(258);
    });

    it('retries a rejected registry lookup at the same block', async (): Promise<void> => {
      const lookup = jest.fn(() => Promise.resolve({ registry: historicalRegistry }));
      const hash = blockHash(1);

      lookup.mockImplementationOnce(() => Promise.reject(new Error('temporary registry failure')));
      rpc.setRegistrySwap(lookup);

      await expect(read(hash)).rejects.toThrow('temporary registry failure');
      expect((await read(hash, 2)).registry).toBe(historicalRegistry);
      expect(lookup).toHaveBeenCalledTimes(2);
    });
  });

  it('creates a single observable for subscriptions (multiple calls)', (): void => {
    const observable1 = rpc.state.subscribeStorage([123]);
    const observable2 = rpc.state.subscribeStorage([123]);

    expect(observable2).toBe(observable1);
  });

  it('creates a single observable for subscriptions (multiple calls, no arguments)', (): void => {
    const observable1 = rpc.chain.subscribeNewHeads();
    const observable2 = rpc.chain.subscribeNewHeads();

    expect(observable2).toBe(observable1);
  });

  it('creates a single observable (multiple calls, different arguments that should be cached together)', (): void => {
    const observable1 = rpc.state.subscribeStorage([keyring.alice.address]);
    const observable2 = rpc.state.subscribeStorage([registry.createType('AccountId', keyring.alice.address)]);

    expect(observable2).toBe(observable1);
  });

  it('creates multiple observables for different values', (): void => {
    const observable1 = rpc.chain.getBlockHash(123);
    const observable2 = rpc.chain.getBlockHash(456);

    expect(observable2).not.toBe(observable1);
  });

  it('subscribes to the same one if within the period (unbsub delay)', async (): Promise<void> => {
    const observable1 = rpc.chain.subscribeNewHeads();
    const sub1 = observable1.subscribe();

    sub1.unsubscribe();

    await new Promise<boolean>((resolve) => {
      setTimeout((): void => {
        const observable2 = rpc.chain.subscribeNewHeads();
        const sub2 = observable2.subscribe();

        expect(observable1).toBe(observable2);

        sub2.unsubscribe();
        resolve(true);
      }, 500);
    });
  });

  it('clears cache if there are no more subscribers', async (): Promise<void> => {
    const observable1 = rpc.chain.subscribeNewHeads();
    const observable2 = rpc.chain.subscribeNewHeads();
    const sub1 = observable1.subscribe();
    const sub2 = observable2.subscribe();

    expect(observable1).toBe(observable2);

    sub1.unsubscribe();
    sub2.unsubscribe();

    await new Promise<boolean>((resolve) => {
      setTimeout((): void => {
        // No more subscribers, now create a new observable
        const observable3 = rpc.chain.subscribeNewHeads();

        expect(observable3).not.toBe(observable1);
        resolve(true);
      }, 3500);
    });
  });

  it('creates different observables for different methods but same arguments', (): void => {
    // params do not match here
    const observable1 = rpc.chain.getHeader('123');
    const observable2 = rpc.chain.getBlockHash('123');

    expect(observable2).not.toBe(observable1);
  });

  it('creates single observables for subsequent one-shots', (): void => {
    const observable1 = rpc.chain.getBlockHash(123);
    const observable2 = rpc.chain.getBlockHash(123);

    expect(observable2).toBe(observable1);
  });

  it('creates multiple observables for subsequent one-shots delayed', async (): Promise<void> => {
    const observable1 = rpc.chain.getBlockHash(123);

    const sub = observable1.subscribe((): void => {
      sub.unsubscribe();
    });

    expect(rpc.chain.getBlockHash(123)).toBe(observable1);

    await new Promise<boolean>((resolve) => {
      setTimeout((): void => {
        expect(rpc.chain.getBlockHash(123)).not.toBe(observable1);
        resolve(true);
      }, 3500);
    });
  });
});
