import type { Arc, Network } from '../graph/network';
import type { Observation } from '../field/observations';
import type { Position } from '../locate/project';
import { passability, type Block, type Profile } from '../rules/passability';
import type { Entrance, EntranceClosure } from '../entrances/model';
import { planDestinationEntrances, planEntranceOption } from './entrance';

export type Leg = {
  arc: Arc;
  metres: number;
  fromFraction: number;
  toFraction: number;
};
export type BlockedArc = { arc: Arc; reasons: Block[] };
export type Route = {
  kind: 'route';
  regionId: string;
  revision: number;
  origin: Position;
  destination: string;
  profile: Profile;
  evaluatedAt: number;
  legs: Leg[];
  metres: number;
  /**
   * When the route terminates at a specific entrance (door), its id.
   * Absent for plain place-to-place routing that ends at a destination node.
   */
  entranceId?: string;
};
export type NoRoute = {
  kind: 'unavailable';
  cause: 'location' | 'blocked-position' | 'disconnected';
  blocked: BlockedArc[];
};
export type RouteResult = Route | NoRoute;
export type Request = {
  regionId: string;
  revision: number;
  origin: Position;
  destination: string;
  profile: Profile;
  observations: readonly Observation[];
  at: number;
  /** Optional entrance model for the destination; enables door-aware routing. */
  entrances?: readonly Entrance[];
  /** Time-windowed closures recorded against entrances. */
  entranceClosures?: readonly EntranceClosure[];
  /** Commit one specific entrance instead of selecting the shortest compliant one. */
  entranceId?: string;
};

type Label = { node: string; metres: number; previous?: Label; leg?: Leg };

function planWithEntrances(network: Network, request: Request): RouteResult {
  const entranceRequest = {
    regionId: request.regionId,
    revision: request.revision,
    origin: request.origin,
    destination: request.destination,
    profile: request.profile,
    observations: request.observations,
    entranceClosures: request.entranceClosures ?? [],
    at: request.at,
  };
  if (request.entranceId) {
    const entrance = request.entrances?.find(item => item.id === request.entranceId);
    if (!entrance) return { kind: 'unavailable', cause: 'location', blocked: [] };
    const option = planEntranceOption(network, entranceRequest, entrance);
    if (option.compliant && option.route) return option.route;
    return {
      kind: 'unavailable',
      cause: request.origin.kind === 'lost' ? 'location'
        : option.blocked.length > 0 ? 'blocked-position' : 'disconnected',
      blocked: option.blocked,
    };
  }
  const plan = planDestinationEntrances(network, entranceRequest, request.entrances ?? []);
  const recommended = plan.compliantOptions[0];
  if (recommended?.route) return recommended.route;
  const blocked = new Map<string, BlockedArc>();
  for (const option of plan.options) {
    for (const entry of option.blocked) {
      blocked.set(entry.arc.edge.id + '/' + entry.arc.direction, entry);
    }
  }
  return {
    kind: 'unavailable',
    cause: request.origin.kind === 'lost' ? 'location'
      : blocked.size > 0 ? 'blocked-position' : 'disconnected',
    blocked: [...blocked.values()],
  };
}

function legFor(arc: Arc, from: number): Leg {
  const to = arc.direction === 'forward' ? 1 : 0;
  return { arc, fromFraction: from, toFraction: to,
    metres: Math.abs(to - from) * arc.edge.metres };
}

export function plan(network: Network, request: Request): RouteResult {
  if (request.entrances && request.entrances.length > 0 &&
      request.entrances.some(entrance => entrance.destinationId === request.destination)) {
    return planWithEntrances(network, request);
  }
  const { origin, destination, profile, at } = request;
  const observations = request.observations.filter(row =>
    row.regionId === request.regionId && row.revision === request.revision);
  const blocked = new Map<string, BlockedArc>();
  const pending = new Map<string, Label>();

  function canTravel(arc: Arc): boolean {
    const reasons = passability(arc, profile, observations, at);
    if (reasons.length > 0) blocked.set(arc.edge.id + '/' + arc.direction, { arc, reasons });
    return reasons.length === 0;
  }

  function startFromSegment(): void {
    if (origin.kind !== 'segment') return;
    const edge = network.segments.get(origin.edgeId);
    if (!edge || !Number.isFinite(origin.fraction) || origin.fraction <= 0 || origin.fraction >= 1) return;
    for (const arc of network.arcs(edge)) {
      if (!canTravel(arc)) continue;
      const leg = legFor(arc, origin.fraction);
      pending.set(arc.to, { node: arc.to, metres: leg.metres, leg });
    }
  }

  if (origin.kind === 'lost' || !network.places.has(destination)) {
    return { kind: 'unavailable', cause: 'location', blocked: [] };
  }
  if (origin.kind === 'place' && network.places.has(origin.placeId)) {
    pending.set(origin.placeId, { node: origin.placeId, metres: 0 });
  }
  startFromSegment();
  if (pending.size === 0) {
    return { kind: 'unavailable', cause: blocked.size ? 'blocked-position' : 'location',
      blocked: [...blocked.values()] };
  }

  const settled = new Set<string>();
  while (pending.size > 0) {
    let current: Label | undefined;
    for (const candidate of pending.values()) {
      if (!current || candidate.metres < current.metres ||
          (candidate.metres === current.metres && candidate.node < current.node)) current = candidate;
    }
    if (!current) break;
    if (current.node === destination) {
      const legs: Leg[] = [];
      for (let cursor: Label | undefined = current; cursor?.leg; cursor = cursor.previous) legs.push(cursor.leg);
      return { kind: 'route', regionId: request.regionId, revision: request.revision, origin,
        destination, profile, evaluatedAt: at, legs: legs.reverse(), metres: current.metres };
    }

    pending.delete(current.node);
    settled.add(current.node);
    for (const arc of network.outgoing(current.node)) {
      if (settled.has(arc.to) || !canTravel(arc)) continue;
      const leg = legFor(arc, arc.direction === 'forward' ? 0 : 1);
      const metres = current.metres + leg.metres;
      if (metres < (pending.get(arc.to)?.metres ?? Infinity)) {
        pending.set(arc.to, { node: arc.to, metres, previous: current, leg });
      }
    }
  }
  return { kind: 'unavailable', cause: 'disconnected', blocked: [...blocked.values()] };
}
