import {describe, it, expect, vi, beforeEach} from "vitest";
import {validateGossipBlock} from "../../../../src/chain/validation/block.js";
import {ForkName} from "@lodestar/params";
import {ssz} from "@lodestar/types";
import {generateBlock} from "../../../utils/blocksAndData.js";

describe("validateGossipBlock execution order", () => {
  it("should call getPreState before verifySignatureSets", async () => {
    const callOrder: string[] = [];

    const {block, rootHex} = generateBlock({forkName: ForkName.capella, slot: 100});
    const signedBlock = block;

    const mockChain = {
      config: {
        getForkName: () => ForkName.capella,
        getForkSeq: () => 0,
        getForkTypes: () => ssz.capella,
        getDomain: () => new Uint8Array(32),
      },
      clock: {
        currentSlotWithGossipDisparity: 100,
      },
      forkChoice: {
        getFinalizedCheckpoint: () => ({epoch: 0, root: new Uint8Array(32)}),
        getBlockHexDefaultStatus: (root: string) => {
            if (root === rootHex) return null; // block is not known
            return {slot: 99, executionStatus: "valid"}; // parent is known
        },
        getBlockHexAndBlockHash: () => ({}),
      },
      seenBlockProposers: {
        isKnown: () => false,
        add: vi.fn(),
      },
      opts: {
        maxSkipSlots: 32,
      },
      regen: {
        getPreState: vi.fn().mockImplementation(async () => {
          callOrder.push("getPreState");
          return {
            validatorCount: signedBlock.message.proposerIndex + 1,
            getBeaconProposer: () => signedBlock.message.proposerIndex,
          };
        }),
      },
      shufflingCache: {
        processState: vi.fn(),
      },
      seenBlockInputCache: {
        isVerifiedProposerSignature: () => false,
        markVerifiedProposerSignature: vi.fn(),
      },
      bls: {
        verifySignatureSets: vi.fn().mockImplementation(async () => {
          callOrder.push("verifySignatureSets");
          return true;
        }),
      },
    };

    const mockConfig = {
        getForkTypes: () => ssz.capella,
        getMaxBlobsPerBlock: () => 6,
        getDomain: () => new Uint8Array(32),
    };

    await validateGossipBlock(mockConfig as any, mockChain as any, signedBlock, ForkName.capella);

    expect(callOrder).toEqual(["getPreState", "verifySignatureSets"]);
  });
});
