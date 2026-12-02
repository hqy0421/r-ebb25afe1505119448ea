/**
 * Barrel for the entrance domain. The canonical implementation lives in
 * `./model` (domain types and rules) and `../journey/entrance` (planning and
 * walk-state evaluation); this module re-exports both so callers can import
 * from `../src/entrance`.
 */
export {
  windowActive,
  entranceBlocks,
  compareEntranceIds,
  type Entrance,
  type EntranceAccess,
  type EntranceClosure,
} from '../entrances/model';

export {
  arcKey,
  planEntranceOption,
  planDestinationEntrances,
  planEntrances,
  initialEntrancePlan,
  commitEntrance,
  chooseEntrance,
  entranceOf,
  describeWrongApproach,
  evaluateEntranceWalk,
} from '../journey/entrance';

export type {
  EntrancePlanRequest,
  EntranceOption,
  EntrancePlan,
  ApproachHelp,
  EntranceWalkState,
} from '../journey/entrance';
