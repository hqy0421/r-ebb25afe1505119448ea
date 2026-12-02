import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RegionSource } from '../src/pack/catalog';
import { validateRegion, toNetwork } from '../src/pack/installed';
import { plan } from '../src/journey/route';
import { profiles } from '../src/rules/passability';
import * as entranceBarrel from '../src/entrance';
import * as journeysBarrel from '../src/journey/entrances';
import * as journeyRoot from '../src/journey';
import * as modelBarrel from '../src/entrances';

test('compat barrels and core plan entrance delegation work', async () => {
  assert.equal(typeof entranceBarrel.planDestinationEntrances, 'function');
  assert.equal(typeof entranceBarrel.evaluateEntranceWalk, 'function');
  assert.equal(typeof entranceBarrel.chooseEntrance, 'function');
  assert.equal(typeof journeysBarrel.commitEntrance, 'function');
  assert.equal(typeof modelBarrel.entranceBlocks, 'function');
  assert.equal(typeof journeyRoot.plan, 'function');
  assert.equal(typeof journeyRoot.preview, 'function');
  assert.equal(typeof journeyRoot.evaluateEntranceWalk, 'function');
  assert.equal(entranceBarrel.planEntrances, entranceBarrel.planDestinationEntrances);
  assert.equal(journeysBarrel.chooseEntrance, journeysBarrel.commitEntrance);

  const source = await new RegionSource().fetch('riverside');
  const region = validateRegion(source);
  const network = toNetwork(region);
  const at = Date.UTC(2025, 5, 16, 10);
  const req = {
    regionId: region.id, revision: region.revision,
    origin: { kind: 'place' as const, placeId: 'station' },
    destination: 'library', profile: profiles[0]!,
    observations: [], at,
    entrances: region.entrances!,
  };
  const recommended = plan(network, req);
  assert.equal(recommended.kind, 'route');
  if (recommended.kind === 'route') assert.equal(recommended.entranceId, 'library-main');

  const signal = plan(network, { ...req, entranceId: 'library-signal' });
  assert.equal(signal.kind, 'route');
  if (signal.kind === 'route') assert.equal(signal.entranceId, 'library-signal');

  const market = plan(network, { ...req, entranceId: 'library-market' });
  assert.equal(market.kind, 'unavailable');

  const unknown = plan(network, { ...req, entranceId: 'nope' });
  assert.equal(unknown.kind, 'unavailable');
});
