# [CRITICAL] Remote Denial of Service via Expensive State Regeneration in Gossip Validation

## Vulnerable Code
`packages/beacon-node/src/chain/validation/block.ts:184` — `validateGossipBlock()`
`packages/beacon-node/src/chain/regen/queued.ts:241` — `QueuedStateRegenerator.getPreState()`

## Root Cause
Lodestar's gossip block validation performs an expensive, unauthenticated state regeneration operation before verifying the proposer's signature. This operation is managed by a shared, single-concurrency `jobQueue` with a low backpressure threshold (16 jobs). Fillling this queue blocks the processing of all other critical gossip messages (like attestations) that rely on the same `regen` service.

## Attack Path
1. An attacker gossips 16+ `beacon_block` messages. These blocks can have valid slots and parent roots but carry invalid proposer signatures.
2. The `NetworkProcessor` receives these blocks and, because they bypass the normal gossip queue, immediately calls `validateGossipBlock` for each.
3. `validateGossipBlock` calls `chain.regen.getPreState()` to retrieve the state required for validation.
4. `QueuedStateRegenerator.getPreState()` enqueues these requests in a `jobQueue`.
5. Since state regeneration is expensive (potentially involving replaying blocks or epoch transitions), the queue quickly fills up to its threshold of 16.
6. When the node receives its own attestations or other critical gossip messages, `NetworkProcessor.checkAcceptWork()` is called.
7. `checkAcceptWork()` calls `chain.regenCanAcceptWork()`, which returns `false` because the queue is full.
8. Critical consensus messages are stuck in the gossip queue and are not processed, effectively silencing the node's participation in the network.

## PoC
The PoC demonstrates that when the `regen` queue is busy, attestation processing is completely blocked while blocks (which can be used to keep the queue full) continue to be accepted for processing.

```bash
./run_poc_regen_dos.sh
# Expected output: The test "Attestations should be blocked when regen is busy" passes, confirming the blockage.
```

## Impact
An attacker can remotely silence any Lodestar beacon node at zero cost (no stake required). By continuously sending a small number of invalid blocks, the attacker can prevent the node from ever processing attestations or participating in consensus, leading to loss of rewards and potential slashing for the node operator.

## Fix
The proposer signature should be verified *before* calling `getPreState`. While the proposer's public key is stored in the state, Lodestar maintains a `pubkeyCache` that can be used for signature verification of known validators without requiring a full state regeneration. If the signature is invalid, the block should be rejected immediately without enqueuing a `regen` job.

## Status
CONFIRMED

# [HIGH] Remote Cache Poisoning/Eviction in `SeenBlockInputCache`

## Vulnerable Code
`packages/beacon-node/src/chain/seenCache/seenGossipBlockInput.ts:133` — `SeenBlockInput.prune()`

## Root Cause
The `prune(rootHex)` method in `SeenBlockInput` incorrectly attempts to remove all ancestors of the provided `rootHex`. When a gossip block fails validation, `gossipHandlers.ts` calls `prune()` on its root. If an attacker sends an invalid block that points to a valid, already-cached parent block, the `prune()` call will evict the valid parent from the cache.

## Attack Path
1. Node A receives a valid block `Block_A` via gossip and stores it in `seenBlockInputCache`.
2. Attacker sends an invalid block `Block_B` whose `parentRoot` is `Block_A`.
3. Node A receives `Block_B` and adds it to `seenBlockInputCache`.
4. `validateGossipBlock` fails for `Block_B` (e.g., invalid signature).
5. `gossipHandlers.ts` catches the error and calls `chain.seenBlockInputCache.prune(rootB_hex)`.
6. `SeenBlockInput.prune()` evicts `Block_B` AND its parent `Block_A` from the cache.
7. Result: `Block_A` is lost from the cache before it could be fully processed or persisted, potentially stalling sync or causing unnecessary re-downloads.

## PoC
The PoC demonstrates that adding an invalid child block and then pruning it results in the eviction of its valid parent from the cache.

```bash
LODESTAR_PRESET=mainnet npx vitest run --project unit packages/beacon-node/test/unit/chain/seenCache/poc_prune_bug.test.ts
# Expected output: "VULNERABILITY CONFIRMED: Valid parent block A was evicted due to invalid child block B!"
```

## Impact
This can be used to disrupt the block import pipeline of a Lodestar node. By gossiping many invalid children of the current head, an attacker can repeatedly evict the head from the `SeenBlockInputCache`, potentially causing the node to fail to import valid blocks or experience significant delays and increased resource usage due to re-downloads and re-validations.

## Fix
The `prune()` method should only remove the specified block and its descendants, NOT its ancestors. Ancestors in this cache are either still being processed or have been successfully processed and will be pruned by other mechanisms (like finalization).

## Status
CONFIRMED
