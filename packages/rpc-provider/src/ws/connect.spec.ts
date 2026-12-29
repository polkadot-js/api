// Copyright 2017-2026 @polkadot/rpc-provider authors & contributors
// SPDX-License-Identifier: Apache-2.0

/// <reference types="@polkadot/dev-test/globals.d.ts" />

import type { Mock } from '../mock/testTypes.manual.js';

import { mockWs } from '../mock/mockWs.manual.js';
import { WsProvider } from './index.js';

const TEST_WS_URL = 'ws://localhost-connect.spec.ts:9988';

function sleep (ms = 100): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('onConnect', (): void => {
  let mocks: Mock[];
  let provider: WsProvider | null;

  beforeEach((): void => {
    mocks = [mockWs([], TEST_WS_URL)];
  });

  afterEach(async () => {
    if (provider) {
      await provider.disconnect();
      await sleep();

      provider = null;
    }

    await Promise.all(mocks.map((m) => m.done()));
    await sleep();
  });

  it('Does not connect when autoConnect is false', async () => {
    provider = new WsProvider(TEST_WS_URL, 0);

    await sleep();

    expect(provider.isConnected).toBe(false);

    await provider.connect();
    await sleep();

    expect(provider.isConnected).toBe(true);

    await provider.disconnect();
    await sleep();

    expect(provider.isConnected).toBe(false);
  });

  it('Does connect when autoConnect is true', async () => {
    provider = new WsProvider(TEST_WS_URL, 1);

    await sleep();

    expect(provider.isConnected).toBe(true);
  });

  it('Creates a new WebSocket instance by calling the connect() method', async () => {
    provider = new WsProvider(TEST_WS_URL, false);

    expect(provider.isConnected).toBe(false);
    expect(mocks[0].server.clients().length).toBe(0);

    await provider.connect();
    await sleep();

    expect(provider.isConnected).toBe(true);
    expect(mocks[0].server.clients()).toHaveLength(1);
  });

  it('Connects to first endpoint when an array is given', async () => {
    provider = new WsProvider([TEST_WS_URL], 1);

    await sleep();

    expect(provider.isConnected).toBe(true);
    expect(mocks[0].server.clients()).toHaveLength(1);
  });

  it('Does not allow connect() on already-connected', async () => {
    provider = new WsProvider([TEST_WS_URL], 1);

    await sleep();

    expect(provider.isConnected).toBe(true);

    await expect(
      provider.connect()
    ).rejects.toThrow(/already connected/);
  });

  it('Connects to the second endpoint when the first is unreachable', async () => {
    const endpoints: string[] = ['ws://localhost-unreachable-connect.spec.ts:9956', TEST_WS_URL];

    provider = new WsProvider(endpoints, 1);

    await sleep();

    expect(mocks[0].server.clients()).toHaveLength(1);
    expect(provider.isConnected).toBe(true);
  });

  it('Connects to the second endpoint when the first fails without a close event', async () => {
    const { dispatchEvent } = WebSocket.prototype;
    const closes: (() => boolean)[] = [];

    // the native WebSocket in Node.js 22 only emits error when it fails to connect
    WebSocket.prototype.dispatchEvent = function (event: Event): boolean {
      const dispatch = () => dispatchEvent.call(this, event);

      return event.type === 'close' && this.url.includes('unreachable')
        ? !!closes.push(dispatch)
        : dispatch();
    };

    try {
      provider = new WsProvider(['ws://localhost-unreachable-connect.spec.ts:9956', TEST_WS_URL], 1);

      await sleep();

      expect(mocks[0].server.clients()).toHaveLength(1);
      expect(provider.isConnected).toBe(true);
    } finally {
      WebSocket.prototype.dispatchEvent = dispatchEvent;

      // a late close is ignored, without it the provider never stops on failure
      closes.forEach((dispatch) => dispatch());
    }
  });

  it('Handles a failed connection once when both error and close are emitted', async () => {
    const events: string[] = [];

    provider = new WsProvider('ws://localhost-unreachable-connect.spec.ts:9956', false);
    provider.on('error', () => events.push('error'));
    provider.on('disconnected', () => events.push('disconnected'));

    await provider.connect();
    await sleep();

    expect(events).toEqual(['error', 'disconnected']);
  });

  it('Connects to the second endpoint when the first is dropped', async () => {
    const endpoints: string[] = [TEST_WS_URL, 'ws://localhost-connect.spec.ts:9957'];

    mocks.push(mockWs([], endpoints[1]));

    provider = new WsProvider(endpoints, 1);

    await sleep();

    // Check that first server is connected
    expect(mocks[0].server.clients()).toHaveLength(1);
    expect(mocks[1].server.clients()).toHaveLength(0);

    // Close connection from first server
    mocks[0].server.clients()[0].close();

    await sleep();

    // Check that second server is connected
    expect(mocks[1].server.clients()).toHaveLength(1);
    expect(provider.isConnected).toBe(true);
  });

  it('Round-robin of endpoints on WsProvider', async () => {
    const endpoints: string[] = [
      TEST_WS_URL,
      'ws://localhost-connect.spec.ts:9956',
      'ws://localhost-connect.spec.ts:9957',
      'ws://invalid-connect.spec.ts:9956',
      'ws://localhost-connect.spec.ts:9958'
    ];

    mocks.push(mockWs([], endpoints[1]));
    mocks.push(mockWs([], endpoints[2]));
    mocks.push(mockWs([], endpoints[4]));

    const mockNext = [
      mocks[1],
      mocks[2],
      mocks[3],
      mocks[0]
    ];

    provider = new WsProvider(endpoints, 1);

    for (let round = 0; round < 2; round++) {
      for (let mock = 0; mock < mocks.length; mock++) {
        await sleep();

        // Wwe are connected, the current mock has the connection and the next doesn't
        expect(provider.isConnected).toBe(true);
        expect(mocks[mock].server.clients()).toHaveLength(1);
        expect(mockNext[mock].server.clients()).toHaveLength(0);

        // Close connection from first server
        mocks[mock].server.clients()[0].close();
      }
    }
  });

  describe('retry options', (): void => {
    const UNREACHABLE = 'ws://localhost-unreachable-connect.spec.ts:9956';

    it('Stops after maxRetries, and starts again with connect()', async () => {
      const errors: unknown[] = [];
      let attempts = 0;

      provider = new WsProvider(UNREACHABLE, { delay: 1, maxRetries: 2 });
      provider.on('error', (error) => errors.push(error));
      provider.on('disconnected', () => attempts++);

      await sleep();

      expect(attempts).toBe(3);
      expect(provider.retryError?.message).toMatch(/stopped after 2 retries/);
      expect(errors.at(-1)).toBe(provider.retryError);

      await provider.connect();

      expect(provider.retryError).toBe(null);

      await sleep();

      expect(attempts).toBe(6);
      expect(provider.retryError).not.toBe(null);
    });

    it('Starts counting again after a connection', async () => {
      // each round fails on the first endpoint and connects to the second
      provider = new WsProvider([UNREACHABLE, TEST_WS_URL], { delay: 1, maxRetries: 2 });

      for (let i = 0; i < 3; i++) {
        await sleep();

        expect(provider.isConnected).toBe(true);

        mocks[0].server.clients()[0].close();
      }

      await sleep();

      expect(provider.isConnected).toBe(true);
    });

    it('Cancels the waiting retry on a manual connect()', async () => {
      provider = new WsProvider([UNREACHABLE, TEST_WS_URL], { delay: 50, maxRetries: 1 });

      await sleep(25);
      await provider.connect();
      await sleep(250);

      expect(provider.isConnected).toBe(true);
      expect(provider.retryError).toBe(null);
    });

    it('Increases the delay up to maxDelay once all endpoints have failed', async () => {
      const { random } = Math;
      const { setTimeout: origSetTimeout } = globalThis;
      const delays: number[] = [];

      Math.random = () => 0;
      globalThis.setTimeout = ((fn: () => void, ms?: number, ...args: []) => {
        // only the retries use these delays, run them immediately
        const isRetry = !!ms && ms >= 1_000;

        isRetry && delays.push(ms);

        return origSetTimeout(fn, isRetry ? 1 : ms, ...args);
      }) as typeof setTimeout;

      try {
        provider = new WsProvider([UNREACHABLE, UNREACHABLE], { delay: 1_000, maxDelay: 5_000, maxRetries: 8 });

        await sleep(200);
      } finally {
        Math.random = random;
        globalThis.setTimeout = origSetTimeout;
      }

      expect(delays).toEqual([1_000, 1_000, 2_000, 2_000, 4_000, 4_000, 5_000, 5_000]);
    });

    it('Keeps the options on clone()', async () => {
      const original = new WsProvider(UNREACHABLE, { delay: 1, maxRetries: 0 });

      provider = original.clone();

      await sleep();

      expect(provider.retryError?.message).toMatch(/stopped after 0 retries/);
    });

    it('Throws on invalid options', () => {
      [{ delay: 0 }, { delay: 10, maxDelay: 5 }, { maxRetries: -1 }, { maxRetries: NaN }].forEach((options) =>
        expect(() => new WsProvider(UNREACHABLE, options)).toThrow(/retry options/)
      );
    });
  });
});
