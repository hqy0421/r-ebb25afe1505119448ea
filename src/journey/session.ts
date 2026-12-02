import type { Network } from '../graph/network';
import type { Region } from '../pack/catalog';
import { forRegion, type Observation } from '../field/observations';
import { locate, type Fix, type Position } from '../locate/project';
import type { Profile } from '../rules/passability';
import { plan, type BlockedArc, type Route, type RouteResult } from './route';
import {
  planDestinationEntrances,
  type EntrancePlan,
} from './entrance';

export type Guidance = {
  regionId: string;
  revision: number;
  destination: string;
  position: Position;
  fix: Fix | null;
  /**
   * The explicitly committed entrance (door) for this walk. When set, routing is
   * gated on that entrance's approach direction and passage conditions.
   */
  entranceId?: string;
};

export function begin(route: Route): Guidance {
  return {
    regionId: route.regionId, revision: route.revision, destination: route.destination,
    position: route.origin, fix: null, entranceId: route.entranceId,
  };
}

export function relocate(network: Network, guidance: Guidance, fix: Fix): Guidance {
  return { ...guidance, fix, position: locate(network, fix) };
}

function entranceUnavailable(
  origin: Position,
  blocked: readonly BlockedArc[],
): RouteResult {
  return {
    kind: 'unavailable',
    cause: origin.kind === 'lost' ? 'location' : blocked.length > 0 ? 'blocked-position' : 'disconnected',
    blocked: [...blocked],
  };
}

/** Aggregate arc blocks across every entrance (used by initial planning). */
function allEntranceBlocks(plan: EntrancePlan): BlockedArc[] {
  const blocked = new Map<string, BlockedArc>();
  for (const option of plan.options) {
    for (const entry of option.blocked) {
      blocked.set(entry.arc.edge.id + '/' + entry.arc.direction, entry);
    }
  }
  return [...blocked.values()];
}

export function preview(region: Region, network: Network, origin: string, destination: string,
                        profile: Profile, records: readonly Observation[], at: number): RouteResult {
  if ((region.entrances ?? []).some(entrance => entrance.destinationId === destination)) {
    const plan = planDestinationEntrances(network, {
      regionId: region.id, revision: region.revision,
      origin: { kind: 'place', placeId: origin },
      destination, profile, observations: forRegion(records, region), at,
    }, region.entrances ?? []);
    const recommended = plan.compliantOptions[0];
    if (recommended?.route) return recommended.route;
    return entranceUnavailable({ kind: 'place', placeId: origin }, allEntranceBlocks(plan));
  }
  return plan(network, {
    regionId: region.id, revision: region.revision, origin: { kind: 'place', placeId: origin },
    destination, profile, observations: forRegion(records, region), at,
  });
}

export function resume(region: Region, network: Network, guidance: Guidance,
                       profile: Profile, records: readonly Observation[], at: number): RouteResult {
  if (guidance.regionId !== region.id || guidance.revision !== region.revision) {
    return { kind: 'unavailable', cause: 'location', blocked: [] };
  }
  if ((region.entrances ?? []).some(entrance => entrance.destinationId === guidance.destination)) {
    const plan = planDestinationEntrances(network, {
      regionId: region.id, revision: region.revision,
      origin: guidance.position,
      destination: guidance.destination, profile, observations: forRegion(records, region), at,
    }, region.entrances ?? []);
    // A walk is bound to its explicitly committed entrance. When that entrance
    // cannot be served, report only its own reasons (the choice flow lives in
    // evaluateEntranceWalk and offers the alternatives separately).
    const committed = guidance.entranceId
      ? plan.options.find(option => option.entrance.id === guidance.entranceId)
      : undefined;
    if (committed?.compliant && committed.route) return committed.route;
    if (committed) return entranceUnavailable(guidance.position, committed.blocked);
    const recommended = plan.compliantOptions[0];
    if (recommended?.route) return recommended.route;
    return entranceUnavailable(guidance.position, allEntranceBlocks(plan));
  }
  return plan(network, {
    regionId: region.id, revision: region.revision, origin: guidance.position,
    destination: guidance.destination, profile, observations: forRegion(records, region), at,
  });
}
