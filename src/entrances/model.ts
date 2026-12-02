import type { Direction } from '../graph/network';
import type { Block, Profile } from '../rules/passability';

/**
 * Physical and assistance conditions at a doorway that decide whether the
 * traveler can enter that entrance independently with the selected profile.
 */
export type EntranceAccess = {
  /** Number of steps at the door; 0 means a step-free threshold. */
  steps: number;
  /** Clear doorway width in centimetres. */
  widthCm: number;
  /** The door opens automatically or with powered assistance. */
  automatic: boolean;
};

/**
 * An entrance (door) of a destination building.
 *
 * An entrance is not just a coordinate: legal arrival requires BOTH
 *  - the mandated approach direction (`approachEdgeId` + `approachDirection`),
 *    i.e. the final arc of the route must be the named segment traversed in the
 *    named direction, and
 *  - every doorway passage condition (`access`) and active entrance closure.
 *
 * Reaching the destination/door coordinate by another approach never completes
 * arrival at this entrance.
 */
export type Entrance = {
  id: string;
  /** Place id of the destination building this door belongs to. */
  destinationId: string;
  name: string;
  /** Door coordinate used by the map and by proximity checks. */
  x: number;
  y: number;
  /** Final approach segment that must be traversed. */
  approachEdgeId: string;
  /** Direction in which that segment must be traversed to reach the door. */
  approachDirection: Direction;
  access: EntranceAccess;
  /** Optional human-readable note about the legal approach side. */
  note?: string;
};

/**
 * A time-windowed closure recorded against one entrance itself (for example a
 * locked main door). Half-open window: begins inclusive, ends exclusive, matching
 * segment observations.
 */
export type EntranceClosure = {
  id: string;
  regionId: string;
  revision: number;
  entranceId: string;
  note: string;
  startsAt: number;
  endsAt: number;
};

export function windowActive(startsAt: number, endsAt: number, at: number): boolean {
  return startsAt <= at && at < endsAt;
}

/**
 * Evaluate entrance-level passage conditions for a profile at a clock reading.
 * Returns every failing condition as a block; an empty list means the door is
 * independently enterable and has no active entrance closure.
 */
export function entranceBlocks(
  entrance: Entrance,
  profile: Profile,
  closures: readonly EntranceClosure[],
  at: number,
): Block[] {
  const blocks: Block[] = [];
  const requirements = profile.entry;
  if (requirements) {
    if (entrance.access.steps > requirements.maxSteps) {
      blocks.push({
        code: 'entrance-access',
        message: `This entrance has ${entrance.access.steps} step(s) at the threshold; the selected profile can only enter step-free doors independently.`,
      });
    }
    if (entrance.access.widthCm < requirements.minDoorWidthCm) {
      blocks.push({
        code: 'entrance-access',
        message: `The clear doorway width is ${entrance.access.widthCm} cm; the selected profile needs at least ${requirements.minDoorWidthCm} cm.`,
      });
    }
    if (requirements.requiresAutomatic && !entrance.access.automatic) {
      blocks.push({
        code: 'entrance-access',
        message: 'This door has no automatic or assisted opening required by the selected profile.',
      });
    }
  }
  for (const closure of closures) {
    if (closure.entranceId !== entrance.id) continue;
    if (windowActive(closure.startsAt, closure.endsAt, at)) {
      blocks.push({ code: 'entrance-closure', message: closure.note, observationId: closure.id });
    }
  }
  return blocks;
}

/** Stable total ordering for equal-length entrance candidates. */
export function compareEntranceIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
