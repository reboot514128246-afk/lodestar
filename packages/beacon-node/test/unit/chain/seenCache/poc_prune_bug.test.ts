import {describe, it, expect, beforeEach} from "vitest";
import {generateKeyPair} from "@libp2p/crypto/keys";
import {testLogger} from "@lodestar/logger/test-utils";
import {ForkName} from "@lodestar/params";
import {toRootHex} from "@lodestar/utils";
import {ssz} from "@lodestar/types";
import {BlockInputSource} from "../../../../src/chain/blocks/blockInput/index.js";
import {ChainEventEmitter} from "../../../../src/chain/emitter.js";
import {SeenBlockInput} from "../../../../src/chain/seenCache/seenGossipBlockInput.js";
import {computeNodeIdFromPrivateKey} from "../../../../src/network/subnets/index.js";
import {Clock} from "../../../../src/util/clock.js";
import {CustodyConfig} from "../../../../src/util/dataColumns.js";
import {SerializedCache} from "../../../../src/util/serializedCache.js";
import {
  config,
  generateBlock,
} from "../../../utils/blocksAndData.js";

describe("SeenBlockInputCache Prune Vulnerability PoC", async () => {
  let cache: SeenBlockInput;
  let abortController: AbortController;
  let chainEvents: ChainEventEmitter;
  let serializedCache: SerializedCache;

  const privateKey = await generateKeyPair("secp256k1");
  const nodeId = computeNodeIdFromPrivateKey(privateKey);
  const custodyConfig = new CustodyConfig({config, nodeId});
  const logger = testLogger();

  beforeEach(() => {
    chainEvents = new ChainEventEmitter();
    abortController = new AbortController();
    serializedCache = new SerializedCache();
    const signal = abortController.signal;
    const genesisTime = Math.floor(Date.now() / 1000);
    cache = new SeenBlockInput({
      config,
      custodyConfig,
      clock: new Clock({config, genesisTime, signal}),
      chainEvents,
      signal,
      serializedCache,
      logger,
      metrics: null,
    });
  });

  it("Invalid child block should NOT evict valid parent block", () => {
    // 1. Generate a valid parent block A
    const {block: blockA, rootHex: rootAHex} = generateBlock({forkName: ForkName.capella, slot: 100});

    // 2. Add block A to cache (simulating it was received via gossip and passed validation)
    cache.getByBlock({
        block: blockA,
        blockRootHex: rootAHex,
        source: BlockInputSource.gossip,
        seenTimestampSec: Date.now() / 1000,
    });
    expect(cache.hasBlock(rootAHex)).toBe(true);

    // 3. Generate a child block B that points to A
    const blockBSet = generateBlock({forkName: ForkName.capella, slot: 101, parentRoot: ssz.capella.BeaconBlock.hashTreeRoot(blockA.message)});
    const rootBHexReal = blockBSet.rootHex;

    // 4. Add block B to cache (simulating it just arrived via gossip)
    cache.getByBlock({
        block: blockBSet.block,
        blockRootHex: rootBHexReal,
        source: BlockInputSource.gossip,
        seenTimestampSec: Date.now() / 1000,
    });
    expect(cache.hasBlock(rootBHexReal)).toBe(true);

    // 5. Simulate validation failure for block B and call prune(rootBHex)
    cache.prune(rootBHexReal);

    // 6. Verify that block B is removed (expected)
    expect(cache.hasBlock(rootBHexReal)).toBe(false);

    // 7. Verify that block A is STILL in cache
    const blockAInCache = cache.hasBlock(rootAHex);
    if (!blockAInCache) {
        console.log("VULNERABILITY CONFIRMED: Valid parent block A was evicted due to invalid child block B!");
    }
    expect(blockAInCache).toBe(true);
  });
});
