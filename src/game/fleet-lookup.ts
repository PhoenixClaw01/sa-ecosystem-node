import type { FleetSummary } from "./summarize.js";

/** Result of a fleet read. `unreadableFleetCount` counts owned fleet accounts the pinned bindings could not decode, including those whose state is `{ kind: 'unrecognized' }`. Those fleets are omitted from `fleets`. */
export interface FleetLookup {
  fleets: FleetSummary[];
  unreadableFleetCount: number;
}

/** Most fleet accounts one profile lookup will read one by one after a batched read fails. */
export const MAX_FALLBACK_FLEETS = 500;
/** Fleets read together in one batched request during the fallback. */
export const FALLBACK_BATCH_SIZE = 25;

export interface TolerantFleetReads<T> {
  /** Batched read of the whole profile; throws when any one fleet cannot be decoded. */
  readAll(): Promise<readonly T[]>;
  /** Addresses of fleet accounts owned by the profile, without decoding them. */
  discoverAddresses(): Promise<readonly string[]>;
  /** Batched read of the given addresses; throws when any one cannot be decoded. */
  readMany(addresses: readonly string[]): Promise<readonly T[]>;
  /** Read of one address. */
  readOne(address: string): Promise<T>;
  /** True when the error means "this account could not be decoded", not an outage. */
  isUnreadable(error: unknown): boolean;
  summarize(fleet: T): FleetSummary;
}

/** True when Atlas Kit decoded the fleet but the state variant is newer than the pin. */
function hasUnrecognizedState(summary: FleetSummary): boolean {
  const state = summary.state;
  return Boolean(
    state && typeof state === "object" && "kind" in state && (state as { kind: unknown }).kind === "unrecognized",
  );
}

/** Append a readable fleet, or return 1 when its state is unrecognized and should be counted as unreadable. */
function takeReadableFleet(summary: FleetSummary, fleets: FleetSummary[]): number {
  if (hasUnrecognizedState(summary)) return 1;
  fleets.push(summary);
  return 0;
}

/**
 * Reads a profile's fleets and skips accounts the bindings cannot decode,
 * instead of failing the whole lookup. Other errors still propagate.
 */
export async function readFleetsTolerantly<T>(reads: TolerantFleetReads<T>): Promise<FleetLookup> {
  try {
    const read = await reads.readAll();
    const fleets: FleetSummary[] = [];
    let unreadableFleetCount = 0;
    for (const fleet of read) {
      unreadableFleetCount += takeReadableFleet(reads.summarize(fleet), fleets);
    }
    return { fleets, unreadableFleetCount };
  } catch (error) {
    if (!reads.isUnreadable(error)) throw error;
  }

  const addresses = [...new Set(await reads.discoverAddresses())];
  if (addresses.length > MAX_FALLBACK_FLEETS) {
    throw new Error(
      `This profile owns ${addresses.length} fleet accounts, more than the ${MAX_FALLBACK_FLEETS} this node reads one by one. Read single fleets by fleetAddress instead.`,
    );
  }

  const fleets: FleetSummary[] = [];
  let unreadableFleetCount = 0;
  for (let start = 0; start < addresses.length; start += FALLBACK_BATCH_SIZE) {
    const batch = addresses.slice(start, start + FALLBACK_BATCH_SIZE);
    try {
      const read = await reads.readMany(batch);
      for (const fleet of read) {
        unreadableFleetCount += takeReadableFleet(reads.summarize(fleet), fleets);
      }
      continue;
    } catch (error) {
      if (!reads.isUnreadable(error)) throw error;
    }
    const settled = await Promise.allSettled(batch.map((address) => reads.readOne(address)));
    for (const outcome of settled) {
      if (outcome.status === "fulfilled") {
        unreadableFleetCount += takeReadableFleet(reads.summarize(outcome.value), fleets);
      } else if (reads.isUnreadable(outcome.reason)) {
        unreadableFleetCount += 1;
      } else {
        throw outcome.reason;
      }
    }
  }
  return { fleets, unreadableFleetCount };
}
