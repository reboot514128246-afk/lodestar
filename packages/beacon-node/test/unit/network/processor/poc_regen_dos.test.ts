import {describe, it, expect, vi, beforeEach} from "vitest";
import {NetworkProcessor} from "../../../../src/network/processor/index.js";
import {GossipType} from "../../../../src/network/gossip/interface.js";
import {NetworkEvent} from "../../../../src/network/events.js";
import {ForkName} from "@lodestar/params";
import {ssz} from "@lodestar/types";
import {generateBlock} from "../../../utils/blocksAndData.js";
import {TopicValidatorResult} from "@libp2p/gossipsub";

// Mocking some modules to avoid full node setup
const mockChain = {
  config: {
    getForkName: () => ForkName.capella,
    getForkSeq: () => 0,
    getForkBoundaryAtEpoch: () => ({fork: ForkName.capella, epoch: 0}),
    forkBoundary2ForkDigest: () => new Uint8Array(4),
    getForkTypes: () => ssz.capella,
    MAXIMUM_GOSSIP_CLOCK_DISPARITY: 500,
  },
  clock: {
    currentSlot: 100,
    currentEpoch: 3,
    on: vi.fn(),
  },
  emitter: {
    on: vi.fn(),
    emit: vi.fn(),
  },
  blsThreadPoolCanAcceptWork: () => true,
  regenCanAcceptWork: vi.fn(),
  seenBlock: () => false,
  seenPayloadEnvelope: () => false,
  forkChoice: {
    hasBlockHexUnsafe: () => false,
    hasPayloadHexUnsafe: () => false,
  },
  seenAttestationDatas: {
    onSlot: vi.fn(),
  },
  seenAggregatedAttestations: {
    prune: vi.fn(),
  },
  seenAttesters: {
    prune: vi.fn(),
  },
  seenAggregators: {
    prune: vi.fn(),
  },
  seenPayloadAttesters: {
    prune: vi.fn(),
  },
  seenExecutionPayloadBids: {
    prune: vi.fn(),
  },
  seenProposerPreferences: {
    prune: vi.fn(),
  },
  seenBlockAttesters: {
    prune: vi.fn(),
  },
  beaconProposerCache: {
    prune: vi.fn(),
  },
};

const mockEvents = {
  on: vi.fn(),
  off: vi.fn(),
  emit: vi.fn(),
};

const mockLogger = {
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  verbose: vi.fn(),
};

describe("Regen DoS PoC", () => {
  let networkProcessor: NetworkProcessor;
  let gossipHandlers: any;

  beforeEach(() => {
    vi.resetAllMocks();
    gossipHandlers = {
      [GossipType.beacon_block]: vi.fn(),
      // Attestation handler is batched
      [GossipType.beacon_attestation]: vi.fn().mockImplementation(async (params) => {
          return params.map(() => null);
      }),
      [GossipType.voluntary_exit]: vi.fn().mockImplementation(async () => {}),
    };

    networkProcessor = new NetworkProcessor(
      {
        chain: mockChain as any,
        events: mockEvents as any,
        logger: mockLogger as any,
        metrics: null,
        gossipHandlers,
        // needed for batch handler
        aggregatorTracker: {
            shouldAggregate: () => true
        }
      } as any,
      {}
    );
  });

  it("Attestations should be blocked when regen is busy", async () => {
    // 1. Simulate regen is busy
    mockChain.regenCanAcceptWork.mockReturnValue(false);

    // 2. Prepare a beacon block message
    const {block} = generateBlock({forkName: ForkName.capella, slot: 100});
    const blockMsg = {
      topic: {type: GossipType.beacon_block, boundary: {fork: ForkName.capella, epoch: 0}},
      msg: {data: ssz.capella.SignedBeaconBlock.serialize(block)},
      propagationSource: "peer1",
      seenTimestampSec: Date.now() / 1000,
    };

    // 3. Prepare an attestation message
    const attestation = ssz.capella.Attestation.defaultValue();
    attestation.data.slot = 100;
    const attestationMsg = {
      topic: {type: GossipType.beacon_attestation, subnet: 1, boundary: {fork: ForkName.capella, epoch: 0}},
      msg: {data: ssz.capella.Attestation.serialize(attestation)},
      propagationSource: "peer2",
      seenTimestampSec: Date.now() / 1000,
    };

    // 4. Feed them to network processor
    const onPendingGossipsubMessage = mockEvents.on.mock.calls.find(call => call[0] === NetworkEvent.pendingGossipsubMessage)[1];

    // Send block - should be processed because bypassQueue is true
    onPendingGossipsubMessage(blockMsg);

    // Send attestation - should be queued but NOT processed because regen is busy and bypassQueue is false
    onPendingGossipsubMessage(attestationMsg);

    // Give it a bit of time for any async stuff
    await new Promise(resolve => setTimeout(resolve, 100));

    // 5. Verify expectations
    expect(gossipHandlers[GossipType.beacon_block]).toHaveBeenCalled();
    expect(gossipHandlers[GossipType.beacon_attestation]).not.toHaveBeenCalled();

    // 6. Now simulate regen is free
    mockChain.regenCanAcceptWork.mockReturnValue(true);

    // Trigger executeWork by sending another message
    const voluntaryExit = ssz.phase0.SignedVoluntaryExit.defaultValue();
    const exitMsg = {
        topic: {type: GossipType.voluntary_exit, boundary: {fork: ForkName.capella, epoch: 0}},
        msg: {data: ssz.phase0.SignedVoluntaryExit.serialize(voluntaryExit)},
        propagationSource: "peer3",
        seenTimestampSec: Date.now() / 1000,
    };
    onPendingGossipsubMessage(exitMsg);

    await new Promise(resolve => setTimeout(resolve, 200));

    // Now attestation should have been processed
    expect(mockEvents.emit).toHaveBeenCalledWith(NetworkEvent.gossipMessageValidationResult, expect.objectContaining({
        acceptance: TopicValidatorResult.Accept
    }));
  });
});
