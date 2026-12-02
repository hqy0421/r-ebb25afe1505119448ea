import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RegionSource, type Region } from '../src/pack/catalog';
import { validateRegion, toNetwork, type DeviceStorage } from '../src/pack/installed';
import { EntranceLog } from '../src/field/entranceLog';
import type { Observation } from '../src/field/observations';
import { profiles } from '../src/rules/passability';
import { begin, preview, relocate } from '../src/journey/session';
import {
  commitEntrance,
  evaluateEntranceWalk,
  initialEntrancePlan,
  planDestinationEntrances,
  type EntrancePlan,
} from '../src/journey/entrance';
import type { Entrance, EntranceClosure } from '../src/entrances/model';
import { Network, type Place, type Segment } from '../src/graph/network';
import type { Position } from '../src/locate/project';

const at = Date.UTC(2025, 5, 16, 10);
const wheelchair = profiles[0]!;
const gentle = profiles[1]!;
const walker = profiles[2]!;
const quarterHour = 15 * 60_000;

class MemoryStorage implements DeviceStorage {
  private readonly data = new Map<string, string>();
  async getItem(key: string) { return this.data.get(key) ?? null; }
  async setItem(key: string, value: string) { this.data.set(key, value); }
  async removeItem(key: string) { this.data.delete(key); }
}

async function riverside(): Promise<{ region: Region; network: Network }> {
  const region = (await new RegionSource().fetch('riverside')) as Region;
  return { region, network: toNetwork(region) };
}

function stepsOf(plan: EntrancePlan, id: string): string[] | null {
  const option = plan.options.find(candidate => candidate.entrance.id === id);
  return option?.route?.legs.map(leg =>
    leg.arc.edge.id + '/' + leg.arc.direction) ?? null;
}

function summary(plan: EntrancePlan) {
  return plan.options.map(option => ({
    id: option.entrance.id,
    compliant: option.compliant,
    metres: option.metres,
    steps: option.route?.legs.map(leg =>
      leg.arc.edge.id + '/' + leg.arc.direction +
      (leg.fromFraction > 0 && leg.fromFraction < 1 ? '@' + leg.fromFraction : '')) ?? null,
    codes: option.blocks.map(block => block.code),
  }));
}

function edge(id: string, from: string, to: string, metres: number,
              overrides: Partial<Segment> = {}): Segment {
  return {
    id, name: id, from, to, metres, slope: 0, direction: 'both', surface: 'paved',
    crossing: 'none', broken: false, surveyedOn: '2025-06-10', ...overrides,
  };
}

/** Two entrances with exactly equal total route length to test tie-breaking. */
function equalLengthFixture(): { network: Network; entrances: Entrance[]; request: Parameters<typeof planDestinationEntrances>[1] } {
  const places: Place[] = [
    { id: 'start', name: 'Start', x: 0, y: 0, destination: false },
    { id: 'gate-a', name: 'Gate A', x: 10, y: 0, destination: false },
    { id: 'gate-b', name: 'Gate B', x: 0, y: 10, destination: false },
    { id: 'hall', name: 'Hall', x: 100, y: 0, destination: true },
  ];
  const segments: Segment[] = [
    edge('link-a', 'start', 'gate-a', 90),
    edge('link-b', 'start', 'gate-b', 90),
    edge('door-a-walk', 'gate-a', 'hall', 10),
    edge('door-b-walk', 'gate-b', 'hall', 10),
  ];
  const entrances: Entrance[] = [
    { id: 'zz-door', destinationId: 'hall', name: 'Z door', x: 100, y: 0,
      approachEdgeId: 'door-b-walk', approachDirection: 'forward',
      access: { steps: 0, widthCm: 120, automatic: true } },
    { id: 'aa-door', destinationId: 'hall', name: 'A door', x: 100, y: 0,
      approachEdgeId: 'door-a-walk', approachDirection: 'forward',
      access: { steps: 0, widthCm: 120, automatic: true } },
  ];
  return {
    network: new Network(places, segments),
    entrances,
    request: {
      regionId: 'tie', revision: 1, origin: { kind: 'place', placeId: 'start' },
      destination: 'hall', profile: wheelchair, observations: [], at,
    },
  };
}

/** Short door fails wheelchair doorway conditions; long step-free door wins. */
function accessFixture(): { network: Network; entrances: Entrance[]; request: Parameters<typeof planDestinationEntrances>[1] } {
  const places: Place[] = [
    { id: 'start', name: 'Start', x: 0, y: 0, destination: false },
    { id: 'near', name: 'Near gate', x: 10, y: 0, destination: false },
    { id: 'far', name: 'Far gate', x: 0, y: 10, destination: false },
    { id: 'lib', name: 'Library', x: 100, y: 0, destination: true },
  ];
  const segments: Segment[] = [
    edge('short-link', 'start', 'near', 5),
    edge('short-door-walk', 'near', 'lib', 5),
    edge('long-link', 'start', 'far', 95),
    edge('long-door-walk', 'far', 'lib', 5),
  ];
  const entrances: Entrance[] = [
    { id: 'rough-door', destinationId: 'lib', name: 'Rough door', x: 100, y: 2,
      approachEdgeId: 'short-door-walk', approachDirection: 'forward',
      access: { steps: 1, widthCm: 75, automatic: false } },
    { id: 'smooth-door', destinationId: 'lib', name: 'Smooth door', x: 100, y: -2,
      approachEdgeId: 'long-door-walk', approachDirection: 'forward',
      access: { steps: 0, widthCm: 120, automatic: true } },
  ];
  return {
    network: new Network(places, segments),
    entrances,
    request: {
      regionId: 'access', revision: 1, origin: { kind: 'place', placeId: 'start' },
      destination: 'lib', profile: wheelchair, observations: [], at,
    },
  };
}

test('the library has multiple entrances whose approach and conditions are all required; shortest wins', async () => {
  const { region, network } = await riverside();
  const plan = initialEntrancePlan(region, network, 'station', 'library', wheelchair, [], [], at);

  assert.equal(plan.recommendedId, 'library-main');
  assert.deepEqual(plan.compliantOptions.map(option => option.entrance.id),
    ['library-main', 'library-signal']);

  const main = plan.options.find(option => option.entrance.id === 'library-main')!;
  assert.equal(main.compliant, true);
  assert.equal(main.metres, 109);
  assert.deepEqual(stepsOf(plan, 'library-main'),
    ['platform/forward', 'ramp/forward', 'library-walk/forward']);
  assert.equal(main.route?.entranceId, 'library-main');

  const signal = plan.options.find(option => option.entrance.id === 'library-signal')!;
  assert.equal(signal.compliant, true);
  assert.equal(signal.metres, 162);
  assert.deepEqual(stepsOf(plan, 'library-signal'),
    ['platform/forward', 'ramp/forward', 'courtyard/forward', 'crossing/forward']);
  // The signal door's mandated final arc is the signal crossing, not the library node.
  assert.equal(signal.route?.legs.at(-1)?.arc.edge.id, 'crossing');

  const market = plan.options.find(option => option.entrance.id === 'library-market')!;
  assert.equal(market.compliant, false);
  assert.ok(market.blocks.some(block => block.code === 'entrance-access' && /step/i.test(block.message)));
  assert.ok(market.blocks.some(block => block.code === 'entrance-access' && /width/i.test(block.message)));
  // Its own approach crossing is also a hard restriction for the wheelchair profile.
  assert.ok(market.blocked.some(row => row.arc.edge.id === 'market-crossing'));
});

test('equal-length routes always select the same entrance via the stable id tie-break', () => {
  const fixture = equalLengthFixture();
  const first = planDestinationEntrances(fixture.network, fixture.request, fixture.entrances);
  assert.equal(first.recommendedId, 'aa-door');
  assert.equal(first.options[0]!.entrance.id, 'aa-door');
  const snapshot = JSON.stringify(summary(first));
  for (let i = 0; i < 12; i++) {
    const again = planDestinationEntrances(fixture.network, fixture.request, fixture.entrances);
    assert.equal(again.recommendedId, 'aa-door');
    assert.equal(JSON.stringify(summary(again)), snapshot);
  }
});

test('doorway passage conditions are evaluated against the profile and can override raw distance', () => {
  const fixture = accessFixture();
  const wheelchairPlan = planDestinationEntrances(
    fixture.network, { ...fixture.request, profile: wheelchair }, fixture.entrances);
  assert.equal(wheelchairPlan.recommendedId, 'smooth-door');
  const rough = wheelchairPlan.options.find(option => option.entrance.id === 'rough-door')!;
  assert.equal(rough.compliant, false);
  assert.equal(rough.blocks.filter(block => block.code === 'entrance-access').length, 2);
  assert.equal(rough.metres, 10); // geometry is short even though the door is unusable

  const walkerPlan = planDestinationEntrances(
    fixture.network, { ...fixture.request, profile: walker }, fixture.entrances);
  assert.equal(walkerPlan.recommendedId, 'rough-door');
  const roughForWalker = walkerPlan.options.find(option => option.entrance.id === 'rough-door')!;
  assert.equal(roughForWalker.compliant, true);
  assert.equal(roughForWalker.metres, 10);

  // The gentler wheelchair profile shares the step-free / width requirements.
  const gentlePlan = planDestinationEntrances(
    fixture.network, { ...fixture.request, profile: gentle }, fixture.entrances);
  assert.equal(gentlePlan.recommendedId, 'smooth-door');
});

test('arriving at the door coordinate without the mandated approach yields a legal re-entry route and explanation', async () => {
  const { region, network } = await riverside();
  const plan = initialEntrancePlan(region, network, 'station', 'library', wheelchair, [], [], at);
  const mainGuidance = begin(plan.options.find(option => option.entrance.id === 'library-main')!.route!);

  // The location sample puts the traveller exactly on the Library coordinate.
  const atLibrary = relocate(network, mainGuidance, { x: 110, y: 63, accuracy: 3 });
  assert.deepEqual(atLibrary.position, { kind: 'place', placeId: 'library' });

  const state = evaluateEntranceWalk(region, network, atLibrary, wheelchair, [], [], at);
  assert.equal(state.kind, 'on-route');
  if (state.kind !== 'on-route') throw new Error('expected an on-route corrective plan');
  assert.deepEqual(state.route.legs.map(leg => leg.arc.edge.id + '/' + leg.arc.direction),
    ['library-walk/reverse', 'library-walk/forward']);
  assert.equal(state.route.metres, 80);
  const finalLeg = state.route.legs.at(-1)!;
  assert.equal(finalLeg.arc.edge.id, 'library-walk');
  assert.equal(finalLeg.arc.direction, 'forward');
  assert.ok(state.approachHelp);
  assert.match(state.approachHelp!.message, /Library Main entrance/);
  assert.match(state.approachHelp!.message, /Upper landing/);
  assert.match(state.approachHelp!.message, /Library walk/);
  assert.equal(state.approachHelp!.steps.length, 2);

  // Committing the signal door at the same coordinate demands its own approach.
  const signalGuidance = commitEntrance(atLibrary, 'library-signal');
  const signalState = evaluateEntranceWalk(region, network, signalGuidance, wheelchair, [], [], at);
  assert.equal(signalState.kind, 'on-route');
  if (signalState.kind !== 'on-route') throw new Error('expected signal corrective plan');
  assert.deepEqual(signalState.route.legs.map(leg => leg.arc.edge.id + '/' + leg.arc.direction),
    ['crossing/reverse', 'crossing/forward']);
  assert.equal(signalState.route.metres, 112);
  assert.match(signalState.approachHelp?.message ?? '', /South signal entrance/);
  assert.match(signalState.approachHelp?.message ?? '', /Signal corner/);

  // Being inside the mandated approach segment and moving the right way is accepted.
  const onWalk = relocate(network, mainGuidance, { x: 90, y: 63, accuracy: 3 });
  assert.deepEqual(onWalk.position, { kind: 'segment', edgeId: 'library-walk', fraction: 0.5 });
  const approachState = evaluateEntranceWalk(region, network, onWalk, wheelchair, [], [], at);
  assert.equal(approachState.kind, 'on-route');
  if (approachState.kind !== 'on-route') throw new Error('expected suffix route');
  assert.equal(approachState.approachHelp, null);
  assert.deepEqual(approachState.route.legs.map(leg => leg.arc.edge.id + '/' + leg.arc.direction),
    ['library-walk/forward']);
  assert.equal(approachState.route.metres, 20);
});

test('a selected entrance closing mid-walk reports the reason and offers compliant routes without switching', async () => {
  const { region, network } = await riverside();
  const plan = initialEntrancePlan(region, network, 'station', 'library', wheelchair, [], [], at);
  const guidance = begin(plan.options.find(option => option.entrance.id === 'library-main')!.route!);
  const mid = relocate(network, guidance, { x: 54, y: 75.5, accuracy: 3 });
  assert.deepEqual(mid.position, { kind: 'segment', edgeId: 'ramp', fraction: 0.5 });

  const before = evaluateEntranceWalk(region, network, mid, wheelchair, [], [], at);
  assert.equal(before.kind, 'on-route');
  if (before.kind === 'on-route') assert.equal(before.route.metres, 60.5);

  const closure: EntranceClosure = {
    id: 'closure-main-1', regionId: 'riverside', revision: 1, entranceId: 'library-main',
    note: 'Main door locked for maintenance', startsAt: at, endsAt: at + quarterHour,
  };
  const issue = evaluateEntranceWalk(region, network, mid, wheelchair, [], [closure], at);
  assert.equal(issue.kind, 'choice-required');
  if (issue.kind !== 'choice-required') throw new Error('expected a choice-required state');
  assert.equal(issue.selected?.id, 'library-main');
  assert.ok(issue.reasons.some(block =>
    block.code === 'entrance-closure' && block.message === 'Main door locked for maintenance'));
  assert.deepEqual(issue.alternatives.map(option => option.entrance.id), ['library-signal']);
  const alternative = issue.alternatives[0]!;
  assert.equal(alternative.metres, 113.5);
  assert.deepEqual(alternative.route?.legs.map(leg => leg.arc.edge.id + '/' + leg.arc.direction),
    ['ramp/forward', 'courtyard/forward', 'crossing/forward']);

  // The pure evaluation must not mutate the committed entrance: the gate stays closed.
  assert.equal(mid.entranceId, 'library-main');
  assert.equal(evaluateEntranceWalk(region, network, mid, wheelchair, [], [closure], at).kind,
    'choice-required');

  // Switching happens only through an explicit commit, after which guidance follows it.
  const switched = commitEntrance(mid, 'library-signal');
  assert.equal(switched.entranceId, 'library-signal');
  const following = evaluateEntranceWalk(region, network, switched, wheelchair, [], [closure], at);
  assert.equal(following.kind, 'on-route');
  if (following.kind === 'on-route') {
    assert.equal(following.route.entranceId, 'library-signal');
    assert.equal(following.route.metres, 113.5);
  }

  // Half-open window: at the exclusive end the entrance is compliant again.
  const recovered = evaluateEntranceWalk(
    region, network, mid, wheelchair, [], [closure], at + quarterHour);
  assert.equal(recovered.kind, 'on-route');
  if (recovered.kind === 'on-route') {
    assert.equal(recovered.entrance.id, 'library-main');
    assert.equal(recovered.route.metres, 60.5);
    assert.deepEqual(recovered.route.legs.map(leg => leg.arc.edge.id + '/' + leg.arc.direction),
      ['ramp/forward', 'library-walk/forward']);
  }

  // Withdrawing the closure restores the original route immediately.
  const withdrawn = evaluateEntranceWalk(region, network, mid, wheelchair, [], [], at);
  assert.equal(withdrawn.kind, 'on-route');
});

test('entrance closures persist through the device log and drive the same choice flow', async () => {
  const { region, network } = await riverside();
  const storage = new MemoryStorage();
  const log = new EntranceLog(storage);
  const records = await log.add(region, 'library-main',
    { note: 'Door works', startsAt: at, endsAt: at + 900_000 });
  assert.equal(records.length, 1);
  const reopened = new EntranceLog(storage);
  const readBack = await reopened.read();
  assert.deepEqual(readBack, records);

  const plan = initialEntrancePlan(region, network, 'station', 'library', wheelchair, [], [], at);
  const guidance = begin(plan.options.find(option => option.entrance.id === 'library-main')!.route!);
  const mid = relocate(network, guidance, { x: 54, y: 75.5, accuracy: 3 });
  const issue = evaluateEntranceWalk(region, network, mid, wheelchair, [], readBack, at);
  assert.equal(issue.kind, 'choice-required');
  if (issue.kind === 'choice-required') {
    assert.ok(issue.reasons.some(block => block.message === 'Door works'));
    assert.deepEqual(issue.alternatives.map(option => option.entrance.id), ['library-signal']);
  }
  assert.deepEqual(await log.withdraw(records[0]!.id), []);
});

test('a segment closure at the interior start stops at the position with only the real arc reason and no reverse shortcut', async () => {
  const { region, network } = await riverside();
  const plan = initialEntrancePlan(region, network, 'station', 'library', wheelchair, [], [], at);
  const guidance = begin(plan.options.find(option => option.entrance.id === 'library-main')!.route!);
  const mid = relocate(network, guidance, { x: 54, y: 75.5, accuracy: 3 });
  const rampClosure: Observation = {
    id: 'obs-ramp-barrier', regionId: 'riverside', revision: 1, edgeId: 'ramp',
    note: 'Barrier', startsAt: at, endsAt: at + 900_000,
  };

  const stopped = evaluateEntranceWalk(region, network, mid, wheelchair, [rampClosure], [], at);
  assert.equal(stopped.kind, 'unavailable');
  if (stopped.kind !== 'unavailable') throw new Error('expected unavailable state');
  assert.equal(stopped.result.cause, 'blocked-position');
  assert.deepEqual(
    stopped.result.blocked.map(row => [row.arc.direction, row.reasons[0]?.message]),
    [['forward', 'Barrier']],
  );
  assert.ok(!stopped.result.blocked.some(row => row.arc.edge.id === 'ramp' && row.arc.direction === 'reverse'));

  // A valid new fix at Upper landing restarts the legal final approach.
  const upper = relocate(network, mid, { x: 70, y: 63, accuracy: 3 });
  const resumed = evaluateEntranceWalk(region, network, upper, wheelchair, [rampClosure], [], at);
  assert.equal(resumed.kind, 'on-route');
  if (resumed.kind === 'on-route') {
    assert.deepEqual(resumed.route.legs.map(leg => leg.arc.edge.id + '/' + leg.arc.direction),
      ['library-walk/forward']);
  }
});

test('when every compliant door is closed the flow reports reasons and an empty alternative list', async () => {
  const { region, network } = await riverside();
  const plan = initialEntrancePlan(region, network, 'station', 'library', wheelchair, [], [], at);
  const guidance = begin(plan.options.find(option => option.entrance.id === 'library-main')!.route!);
  const mid = relocate(network, guidance, { x: 54, y: 75.5, accuracy: 3 });
  const closures: EntranceClosure[] = [
    { id: 'c-main', regionId: 'riverside', revision: 1, entranceId: 'library-main',
      note: 'Main door shut', startsAt: at, endsAt: at + quarterHour },
    { id: 'c-signal', regionId: 'riverside', revision: 1, entranceId: 'library-signal',
      note: 'Signal door shut', startsAt: at, endsAt: at + quarterHour },
  ];
  const state = evaluateEntranceWalk(region, network, mid, wheelchair, [], closures, at);
  assert.equal(state.kind, 'choice-required');
  if (state.kind !== 'choice-required') throw new Error('expected choice-required');
  assert.equal(state.alternatives.length, 0);
  assert.ok(state.reasons.some(block => block.message === 'Main door shut'));
  // The committed entrance is still the main one; nothing was switched automatically.
  assert.equal(mid.entranceId, 'library-main');
});

test('installed-region validation preserves entrances and rejects an impossible approach direction', async () => {
  const { region } = await riverside();
  const validated = validateRegion(region);
  assert.equal(validated.entrances?.length, 3);
  assert.ok(validated.entrances?.every(entrance =>
    entrance.approachEdgeId && entrance.access.widthCm > 0));

  const impossible = {
    ...region,
    entrances: [{ ...region.entrances![0]!, approachEdgeId: 'ramp', approachDirection: 'reverse' as const }],
  };
  assert.throws(() => validateRegion(impossible), /approach direction/i);
});

test('the legacy preview/resume API exposes the selected entrance while keeping baseline route shapes', async () => {
  const { region, network } = await riverside();
  const result = preview(region, network, 'station', 'library', wheelchair, [], at);
  assert.equal(result.kind, 'route');
  if (result.kind === 'route') {
    assert.equal(result.entranceId, 'library-main');
    assert.deepEqual(result.legs.map(leg => leg.arc.edge.id + '/' + leg.arc.direction),
      ['platform/forward', 'ramp/forward', 'library-walk/forward']);
  }
  // A destination without entrance metadata keeps plain place-to-place routing.
  const stationResult = preview(region, network, 'library', 'station', wheelchair, [], at);
  assert.equal(stationResult.kind, 'route');
  if (stationResult.kind === 'route') assert.equal(stationResult.entranceId, undefined);
});

test('the gentle profile is routed to the signal entrance by the entrance ranking', async () => {
  const { region, network } = await riverside();
  const plan = initialEntrancePlan(region, network, 'station', 'library', gentle, [], [], at);
  assert.equal(plan.recommendedId, 'library-signal');
  assert.deepEqual(stepsOf(plan, 'library-signal'),
    ['meadow-walk/forward', 'greenway/forward', 'crossing/forward']);
});
