#!/bin/bash
# PoC for Expensive Regen DoS
# This script runs a Vitest test that demonstrates how attestation processing
# is blocked when the regen queue is exhausted by gossip blocks.

LODESTAR_PRESET=mainnet npx vitest run --project unit packages/beacon-node/test/unit/network/processor/poc_regen_dos.test.ts
