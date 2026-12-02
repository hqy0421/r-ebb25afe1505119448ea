import type { Arc, Network } from '../graph/network';
import { pointFor, type Position } from '../locate/project';
import type { Observation } from '../field/observations';
import { passability, type Block, type Profile } from '../rules/passability';
import type { BlockedArc, Leg, NoRoute, Route } from './route';
import type { Guidance } from './session';
import type { Region } from '../pack/catalog';
import {
  compareEntranceIds,
  entranceBlocks,
  type Entrance,
  type EntranceClosure,
} from '../entrances/model';

export type { Entrance, EntranceAccess, EntranceClosure } from '../entrances/model';

export type EntrancePlanRequest = {
  regionId: string;
  revision: number;
  origin: Position;
  destination: string;
  profile: Profile;
  observations: readonly Observation[];
  entranceClosures?: readonly EntranceClosure[];
  at: number;
};

/** One entrance and the route that legally reaches it, or why it cannot be used. */
export type EntranceOption = {
  entrance: Entrance;
  /** True only when doorway conditions pass AND a legal approach route exists. */
  compliant: boolean;
  metres: number | null;
  /** The best route ending with this entrance's mandated approach arc. */
  route: Route | null;
  /** Entrance-level failures: doorway conditions and entrance closures. */
  blocks: Block[];
  /** Arc-level failures encountered while searching for the approach. */
  blocked: BlockedArc[];
};

export type EntrancePlan = {
  regionId: string;
  revision: number;
  destination: string;
  profile: Profile;
  at: number;
  /** Every entrance for the destination, ranked compliant-first by distance then id. */
  options: EntranceOption[];
  compliantOptions: EntranceOption[];
  /** Deterministic shortest compliant entrance; null when none is compliant. */
  recommendedId: string | null;
};

type DLabel = { node: string; metres: number; previous?: DLabel; leg?: Leg };

export function arcKey(arc: Arc): string {
  return arc.edge.id + '/' + arc.direction;
}

function legFrom(arc: Arc, fromFraction: number): Leg {
  const toFraction = arc.direction === 'forward' ? 1 : 0;
  return {
    arc,
    fromFraction,
    toFraction,
    metres: Math.abs(toFraction - fromFraction) * arc.edge.metres,
  };
}

function routeSignature(legs: readonly Leg[]): string {
  return legs
    .map(leg => `${arcKey(leg.arc)}@${leg.fromFraction.toFixed(6)}>${leg.toFraction.toFixed(6)}`)
    .join('|');
}

function chainLegs(label: DLabel): Leg[] {
  const legs: Leg[] = [];
  let cursor: DLabel | undefined = label;
  while (cursor) {
    const leg = cursor.leg;
    if (!leg) break;
    legs.push(leg);
    cursor = cursor.previous;
  }
  return legs.reverse();
}

/**
 * Plan the best legal route to ONE entrance.
 *
 * The returned route always finishes with the entrance's mandated approach arc
 * in its mandated direction (or the legal suffix of that arc when the origin is
 * inside it travelling the right way). Reaching the destination coordinate via
 * any other arc is not accepted as arrival.
 */
export function planEntranceOption(
  network: Network,
  request: EntrancePlanRequest,
  entrance: Entrance,
): EntranceOption {
  const observations = request.observations.filter(row =>
    row.regionId === request.regionId && row.revision === request.revision);
  const closures = (request.entranceClosures ?? []).filter(row =>
    row.regionId === request.regionId && row.revision === request.revision);
  const blockedMap = new Map<string, BlockedArc>();

  function canTravel(arc: Arc): boolean {
    const reasons = passability(arc, request.profile, observations, request.at);
    if (reasons.length > 0) blockedMap.set(arcKey(arc), { arc, reasons });
    return reasons.length === 0;
  }

  const blocks = entranceBlocks(entrance, request.profile, closures, request.at);
  const failed = (): EntranceOption => ({
    entrance, compliant: false, metres: null, route: null,
    blocks, blocked: [...blockedMap.values()],
  });

  const approachEdge = network.segments.get(entrance.approachEdgeId);
  const requiredArc = approachEdge
    ? network.arcs(approachEdge).find(arc => arc.direction === entrance.approachDirection)
    : undefined;
  if (!requiredArc) {
    blocks.push({
      code: 'break',
      message: `The approach segment ${entrance.approachEdgeId} is not mapped in the required direction.`,
    });
    return failed();
  }

  if (request.origin.kind === 'lost') return failed();
  if (request.origin.kind === 'place' && !network.places.has(request.origin.placeId)) return failed();
  if (request.origin.kind === 'segment') {
    const originEdge = network.segments.get(request.origin.edgeId);
    if (!originEdge || !Number.isFinite(request.origin.fraction) ||
        request.origin.fraction <= 0 || request.origin.fraction >= 1) {
      return failed();
    }
  }
  if (!network.places.has(request.destination)) return failed();

  // Dijkstra over legal arcs from the (possibly interior) origin. Labels keep
  // the same deterministic (distance, node id) selection as the core planner.
  const pending = new Map<string, DLabel>();
  if (request.origin.kind === 'place') {
    pending.set(request.origin.placeId, { node: request.origin.placeId, metres: 0 });
  }
  if (request.origin.kind === 'segment') {
    const originEdge = network.segments.get(request.origin.edgeId)!;
    const fraction = request.origin.fraction;
    for (const arc of network.arcs(originEdge)) {
      if (!canTravel(arc)) continue;
      const leg = legFrom(arc, fraction);
      pending.set(arc.to, { node: arc.to, metres: leg.metres, leg });
    }
  }

  const settled = new Set<string>();
  const best = new Map<string, DLabel>();
  while (pending.size > 0) {
    let current: DLabel | undefined;
    for (const candidate of pending.values()) {
      if (!current || candidate.metres < current.metres ||
          (candidate.metres === current.metres && candidate.node < current.node)) {
        current = candidate;
      }
    }
    if (!current) break;
    pending.delete(current.node);
    if (settled.has(current.node)) continue;
    settled.add(current.node);
    best.set(current.node, current);

    for (const arc of network.outgoing(current.node)) {
      if (settled.has(arc.to) || !canTravel(arc)) continue;
      const leg = legFrom(arc, arc.direction === 'forward' ? 0 : 1);
      const metres = current.metres + leg.metres;
      const existing = pending.get(arc.to);
      if (!existing || metres < existing.metres) {
        pending.set(arc.to, { node: arc.to, metres, previous: current, leg });
      }
    }
  }

  type Candidate = { legs: Leg[]; metres: number };
  const candidates: Candidate[] = [];

  // Candidate 1: the origin is inside the mandated approach segment and the
  // traveller continues along it in the required direction to the door.
  if (request.origin.kind === 'segment' && request.origin.edgeId === requiredArc.edge.id) {
    const suffix = legFrom(requiredArc, request.origin.fraction);
    if (canTravel(requiredArc)) candidates.push({ legs: [suffix], metres: suffix.metres });
  }

  // Candidate 2: shortest legal route to the approach arc's tail, then the full
  // mandated approach arc as the final leg. When the origin already sits at the
  // door node (the arc's head), this is the legal "leave and come back via the
  // required approach" corrective route.
  if (canTravel(requiredArc)) {
    const tail = best.get(requiredArc.from);
    if (tail) {
      const approachLeg = legFrom(requiredArc, requiredArc.direction === 'forward' ? 0 : 1);
      candidates.push({
        legs: [...chainLegs(tail), approachLeg],
        metres: tail.metres + approachLeg.metres,
      });
    }
  }

  if (candidates.length === 0) return failed();

  // Deterministic choice between equally long constructions for one entrance.
  candidates.sort((a, b) => a.metres - b.metres ||
    routeSignature(a.legs).localeCompare(routeSignature(b.legs)));
  const chosen = candidates[0]!;
  const route: Route = {
    kind: 'route',
    regionId: request.regionId,
    revision: request.revision,
    origin: request.origin,
    destination: request.destination,
    profile: request.profile,
    evaluatedAt: request.at,
    legs: chosen.legs,
    metres: chosen.metres,
    entranceId: entrance.id,
  };
  return {
    entrance,
    compliant: blocks.length === 0,
    metres: chosen.metres,
    route,
    blocks,
    blocked: [...blockedMap.values()],
  };
}

/** Plan every entrance of one destination and rank them deterministically. */
export function planDestinationEntrances(
  network: Network,
  request: EntrancePlanRequest,
  entrances: readonly Entrance[],
): EntrancePlan {
  const options = entrances
    .filter(entrance => entrance.destinationId === request.destination)
    .map(entrance => planEntranceOption(network, request, entrance));

  options.sort((a, b) => {
    if (a.compliant !== b.compliant) return a.compliant ? -1 : 1;
    if (a.compliant && b.compliant) {
      if (a.metres !== b.metres) return (a.metres ?? Infinity) - (b.metres ?? Infinity);
      return compareEntranceIds(a.entrance.id, b.entrance.id);
    }
    return compareEntranceIds(a.entrance.id, b.entrance.id);
  });

  const compliantOptions = options.filter(option => option.compliant && option.route);
  return {
    regionId: request.regionId,
    revision: request.revision,
    destination: request.destination,
    profile: request.profile,
    at: request.at,
    options,
    compliantOptions,
    recommendedId: compliantOptions[0]?.entrance.id ?? null,
  };
}

/** Initial planning from a selectable place (the "From" chooser). */
export function initialEntrancePlan(
  region: Region,
  network: Network,
  originPlaceId: string,
  destinationId: string,
  profile: Profile,
  records: readonly Observation[],
  closures: readonly EntranceClosure[],
  at: number,
): EntrancePlan {
  return planDestinationEntrances(network, {
    regionId: region.id,
    revision: region.revision,
    origin: { kind: 'place', placeId: originPlaceId },
    destination: destinationId,
    profile,
    observations: records,
    entranceClosures: closures,
    at,
  }, region.entrances ?? []);
}

/** The explicit, user-committed entrance for an active walk. */
export function commitEntrance(guidance: Guidance, entranceId: string): Guidance {
  return { ...guidance, entranceId };
}

/** Common alias for the deterministic multi-entrance planner. */
export const planEntrances = planDestinationEntrances;

/** Common alias for the explicit entrance switch. */
export const chooseEntrance = commitEntrance;

export function entranceOf(region: Region, entranceId: string | undefined): Entrance | undefined {
  return region.entrances?.find(entrance => entrance.id === entranceId);
}

export type ApproachHelp = {
  entranceName: string;
  segmentName: string;
  fromName: string;
  toName: string;
  message: string;
  steps: string[];
};

function legInstruction(network: Network, leg: Leg): string {
  const target = network.places.get(leg.arc.to);
  const targetName = target?.name ?? leg.arc.to;
  const partial = leg.fromFraction > 0 && leg.fromFraction < 1;
  return `${partial ? 'From your current position on ' : ''}${leg.arc.edge.name} toward ${targetName}`;
}

/**
 * Detect the clause "already at the entrance coordinate but the mandated approach
 * is not satisfied" and build the legal re-entry explanation. In the planner this
 * appears as a route that leaves the door node and returns over the required
 * approach arc; we surface exactly how to enter lawfully.
 */
export function describeWrongApproach(
  network: Network,
  entrance: Entrance,
  position: Position,
  route: Route,
): ApproachHelp | null {
  const edge = network.segments.get(entrance.approachEdgeId);
  if (!edge) return null;
  const requiredArc = network.arcs(edge).find(arc => arc.direction === entrance.approachDirection);
  if (!requiredArc) return null;

  const doorNode = requiredArc.to;
  const doorPlace = network.places.get(doorNode);
  const point = pointFor(network, position);
  const atDoor = position.kind === 'place'
    ? position.placeId === doorNode
    : point && doorPlace
      ? Math.hypot(point.x - doorPlace.x, point.y - doorPlace.y) <= 4
      : false;
  if (!atDoor) return null;

  const finalLeg = route.legs[route.legs.length - 1];
  if (!finalLeg || finalLeg.arc.edge.id !== edge.id ||
      finalLeg.arc.direction !== entrance.approachDirection) {
    return null;
  }
  // A single suffix leg means the traveller is already on the legal approach.
  if (route.legs.length < 2) return null;

  const fromName = network.places.get(requiredArc.from)?.name ?? requiredArc.from;
  const toName = doorPlace?.name ?? doorNode;
  return {
    entranceName: entrance.name,
    segmentName: edge.name,
    fromName,
    toName,
    message:
      `You are already at the ${toName} coordinate, but ${entrance.name} can only be entered ` +
      `when you approach along ${edge.name} from ${fromName}. The coordinate alone does not ` +
      `satisfy the entrance's approach condition. Follow the listed legs back to ${fromName}, ` +
      `then finish along ${edge.name} toward ${toName} and enter ${entrance.name}.`,
    steps: route.legs.map(leg => legInstruction(network, leg)),
  };
}

/**
 * Derive the walk state for an active guidance session at the current clock and
 * records. This is a pure read: it never changes the committed entrance. When the
 * committed entrance becomes unusable it returns `choice-required` with the
 * reasons and the still-compliant alternatives; the caller must wait for an
 * explicit `commitEntrance` before switching.
 */
export type EntranceWalkState =
  | { kind: 'on-route'; route: Route; entrance: Entrance; approachHelp: ApproachHelp | null }
  | {
      kind: 'choice-required';
      selected: Entrance | null;
      reasons: Block[];
      alternatives: EntranceOption[];
      blocked: BlockedArc[];
    }
  | { kind: 'unavailable'; result: NoRoute };

export function evaluateEntranceWalk(
  region: Region,
  network: Network,
  guidance: Guidance,
  profile: Profile,
  records: readonly Observation[],
  closures: readonly EntranceClosure[],
  at: number,
): EntranceWalkState {
  const locationFailure = (): EntranceWalkState => ({
    kind: 'unavailable',
    result: { kind: 'unavailable', cause: 'location', blocked: [] },
  });
  if (guidance.regionId !== region.id || guidance.revision !== region.revision) {
    return locationFailure();
  }

  const entrances = region.entrances ?? [];
  const plan = planDestinationEntrances(network, {
    regionId: region.id,
    revision: region.revision,
    origin: guidance.position,
    destination: guidance.destination,
    profile,
    observations: records,
    entranceClosures: closures,
    at,
  }, entrances);

  const committed = entranceOf(region, guidance.entranceId) ?? null;
  const option = committed
    ? plan.options.find(candidate => candidate.entrance.id === committed.id) ?? null
    : null;

  if (option?.compliant && option.route && committed) {
    return {
      kind: 'on-route',
      route: option.route,
      entrance: committed,
      approachHelp: describeWrongApproach(network, committed, guidance.position, option.route),
    };
  }

  const reasons = option ? [...option.blocks] : [];
  const blocked = option ? option.blocked : [];
  const alternatives = plan.compliantOptions;

  // The committed door (or its route) is unusable. Surface why and offer the
  // remaining compliant doors; never switch the committed entrance here.
  if (alternatives.length > 0 || reasons.length > 0) {
    return { kind: 'choice-required', selected: committed, reasons, alternatives, blocked };
  }

  const cause: NoRoute['cause'] = guidance.position.kind === 'lost'
    ? 'location'
    : blocked.length > 0
      ? 'blocked-position'
      : 'disconnected';
  return {
    kind: 'unavailable',
    result: { kind: 'unavailable', cause, blocked },
  };
}
