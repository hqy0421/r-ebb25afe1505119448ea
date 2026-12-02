import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Pressable, SafeAreaView, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { RegionSource, type Region } from '../pack/catalog';
import { InstalledRegions, toNetwork } from '../pack/installed';
import { FieldLog, forRegion, type Observation } from '../field/observations';
import { EntranceLog } from '../field/entranceLog';
import { active, profiles } from '../rules/passability';
import { begin, preview, relocate, resume, type Guidance } from '../journey/session';
import {
  commitEntrance, evaluateEntranceWalk, initialEntrancePlan,
  type EntranceOption, type EntrancePlan, type EntranceWalkState,
} from '../journey/entrance';
import { windowActive, type EntranceClosure } from '../entrances/model';
import type { Route, RouteResult } from '../journey/route';
import { RegionMap } from './RegionMap';

const source = new RegionSource();
const installed = new InstalledRegions(AsyncStorage);
const field = new FieldLog(AsyncStorage);
const entranceLog = new EntranceLog(AsyncStorage);
const minute = 60_000;
const demoStart = Date.UTC(2025, 5, 16, 10);

function Action({ label, onPress, selected, disabled, primary }: {
  label: string;
  onPress: () => void;
  selected?: boolean;
  disabled?: boolean;
  primary?: boolean;
}) {
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ selected, disabled }}
      onPress={onPress} disabled={disabled}
      style={({ pressed }) => [styles.action, (selected || primary) && styles.chosen,
        disabled && styles.disabled, pressed && styles.pressed]}>
      <Text style={[styles.actionText, (selected || primary) && styles.chosenText]}>{label}</Text>
    </Pressable>
  );
}

function Card({ title, children }: { title: string; children: ReactNode }) {
  return <View style={styles.card}><Text accessibilityRole="header" style={styles.heading}>{title}</Text>{children}</View>;
}

function RouteDetails({ result, region }: { result: RouteResult; region: Region }) {
  if (result.kind === 'unavailable') {
    const message = {
      location: 'Position unavailable. Use a usable location sample to resume.',
      'blocked-position': 'Stopped at the current segment. No allowed way off this segment is confirmed.',
      disconnected: 'No route meets the selected conditions.',
    }[result.cause];
    return <View style={styles.stack}>
      <Text accessibilityLiveRegion="polite" style={styles.warning}>{message}</Text>
      {result.blocked.map(({ arc, reasons }) => (
        <Text key={arc.edge.id + '/' + arc.direction} style={styles.body}>
          {arc.edge.name} toward {region.places.find(place => place.id === arc.to)?.name ?? arc.to}
          {' · '}{reasons.map(reason => reason.message).join(' ')}
        </Text>
      ))}
    </View>;
  }
  return <View style={styles.stack}>
    <Text accessibilityLiveRegion="polite" style={styles.summary}>
      {result.legs.length ? Math.round(result.metres) + ' m remaining' : 'At the destination'}
    </Text>
    {result.legs.map(({ arc, metres, fromFraction }, i) => (
      <View key={arc.edge.id + '/' + i} style={styles.leg}>
        <Text style={styles.label}>{arc.edge.name} · {Math.round(metres)} m</Text>
        <Text style={styles.body}>
          {fromFraction > 0 && fromFraction < 1 ? 'From current position toward ' : 'Toward '}
          {region.places.find(place => place.id === arc.to)?.name ?? arc.to}
          {' · grade '}{arc.slope}% · {arc.edge.surface}
        </Text>
        <Text style={styles.muted}>
          {arc.edge.crossing === 'none' ? 'Path' : arc.edge.crossing === 'signal' ? 'Signal crossing' : 'Marked crossing'}
          {' · survey '}{arc.edge.surveyedOn}
        </Text>
      </View>
    ))}
  </View>;
}

export default function App() {
  const [regions, setRegions] = useState<Region[]>([]);
  const [records, setRecords] = useState<Observation[]>([]);
  const [regionId, setRegionId] = useState('');
  const [offline, setOffline] = useState(false);
  const [busy, setBusy] = useState(true);
  const [storageReady, setStorageReady] = useState(false);
  const [notice, setNotice] = useState('');
  const [origin, setOrigin] = useState('');
  const [destination, setDestination] = useState('');
  const [profileId, setProfileId] = useState(profiles[0]!.id);
  const [guidance, setGuidance] = useState<Guidance | null>(null);
  const [at, setAt] = useState(demoStart);
  const [edgeId, setEdgeId] = useState('');
  const [note, setNote] = useState('');
  const [windowMinutes, setWindowMinutes] = useState(30);
  const [entranceRecords, setEntranceRecords] = useState<EntranceClosure[]>([]);
  const [planEntranceId, setPlanEntranceId] = useState<string | null>(null);
  const [closureTargetKind, setClosureTargetKind] = useState<'segment' | 'entrance'>('segment');
  const [entranceTargetId, setEntranceTargetId] = useState('');
  const writeInProgress = useRef(false);

  const region = regions.find(item => item.id === regionId);
  const network = region && toNetwork(region);
  const profile = profiles.find(item => item.id === profileId) ?? profiles[0]!;
  const destinations = region?.places.filter(place => place.destination) ?? [];
  const observations = region ? forRegion(records, region) : [];
  const activeIds = new Set(observations.filter(row => active(row, at)).map(row => row.edgeId));
  const destinationEntrances = region?.entrances?.filter(entrance => entrance.destinationId === destination) ?? [];
  const walkEntrances = region?.entrances
    ?.filter(entrance => entrance.destinationId === guidance?.destination) ?? [];
  const entrancePlan: EntrancePlan | undefined =
    region && network && !guidance && origin && destination && destinationEntrances.length > 0
      ? initialEntrancePlan(region, network, origin, destination, profile, records, entranceRecords, at)
      : undefined;
  const walkState: EntranceWalkState | undefined =
    region && network && guidance && walkEntrances.length > 0
      ? evaluateEntranceWalk(region, network, guidance, profile, records, entranceRecords, at)
      : undefined;
  const classicResult: RouteResult | undefined = region && network ? (
    guidance
      ? walkEntrances.length === 0 ? resume(region, network, guidance, profile, records, at) : undefined
      : origin && destination && destinationEntrances.length === 0
        ? preview(region, network, origin, destination, profile, records, at)
        : undefined
  ) : undefined;
  const planSelectedId = planEntranceId &&
    entrancePlan?.options.some(option => option.entrance.id === planEntranceId && option.compliant)
    ? planEntranceId
    : entrancePlan?.recommendedId ?? null;
  const planOption: EntranceOption | undefined =
    entrancePlan?.options.find(option => option.entrance.id === planSelectedId);
  const planRoute: Route | undefined = planOption?.compliant ? planOption.route ?? undefined : undefined;
  const startRoute: Route | undefined = !guidance
    ? planRoute ?? (classicResult?.kind === 'route' ? classicResult : undefined)
    : undefined;
  const mapRoute: Route | undefined = walkState?.kind === 'on-route'
    ? walkState.route
    : planRoute ?? (classicResult?.kind === 'route' ? classicResult : undefined);
  const alternativeRoutes: Route[] = walkState?.kind === 'choice-required'
    ? walkState.alternatives.map(option => option.route).filter((route): route is Route => route !== null)
    : [];

  function selectRegion(next?: Region) {
    const places = next?.places.filter(place => place.destination) ?? [];
    setRegionId(next?.id ?? '');
    setOrigin(places[0]?.id ?? '');
    setDestination(places[1]?.id ?? '');
    setEdgeId(next?.segments[0]?.id ?? '');
    setEntranceTargetId(next?.entrances?.[0]?.id ?? '');
    setClosureTargetKind('segment');
    setPlanEntranceId(null);
    setNote('');
    setGuidance(null);
  }

  useEffect(() => {
    let live = true;
    Promise.all([installed.read(), field.read(), entranceLog.read()])
      .then(([storedRegions, storedRecords, storedEntranceRecords]) => {
      if (!live) return;
      setRegions(storedRegions);
      setRecords(storedRecords);
      setEntranceRecords(storedEntranceRecords);
      selectRegion(storedRegions[0]);
      setStorageReady(true);
    }).catch(error => {
      if (live) setNotice(String(error.message ?? error));
    }).finally(() => {
      if (live) setBusy(false);
    });
    return () => { live = false; };
  }, []);

  async function write(operation: () => Promise<void>) {
    if (writeInProgress.current || !storageReady) return;
    writeInProgress.current = true;
    setBusy(true);
    setNotice('');
    try {
      await operation();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Device storage is unavailable.');
    } finally {
      setBusy(false);
      writeInProgress.current = false;
    }
  }

  function download(id: string) {
    if (offline) return;
    void write(async () => {
      const next = await installed.download(source, id);
      setRegions(next);
      if (!regionId) selectRegion(next.find(item => item.id === id));
      setNotice('Region saved to this device.');
    });
  }

  function remove(id: string) {
    if (guidance?.regionId === id) return;
    void write(async () => {
      const next = await installed.remove(id);
      setRegions(next);
      if (id === regionId) selectRegion(next[0]);
      setNotice('Region removed from this device.');
    });
  }

  function addObservation() {
    if (!region) return;
    void write(async () => {
      const next = await field.add(region, { edgeId, note, startsAt: at, endsAt: at + windowMinutes * minute });
      setRecords(next);
      setNote('');
      setNotice('Closure saved on this device.');
    });
  }

  function withdraw(id: string) {
    void write(async () => {
      setRecords(await field.withdraw(id));
      setNotice('Closure withdrawn.');
    });
  }

  function addEntranceObservation() {
    if (!region || !entranceTargetId) return;
    void write(async () => {
      const next = await entranceLog.add(region, entranceTargetId, {
        note, startsAt: at, endsAt: at + windowMinutes * minute,
      });
      setEntranceRecords(next);
      setNote('');
      setNotice('Entrance closure saved on this device.');
    });
  }

  function withdrawEntrance(id: string) {
    void write(async () => {
      setEntranceRecords(await entranceLog.withdraw(id));
      setNotice('Entrance closure withdrawn.');
    });
  }

  function chooseDestination(id: string) {
    setDestination(id);
    setPlanEntranceId(null);
  }

  function chooseProfile(id: string) {
    setProfileId(id);
    setPlanEntranceId(null);
  }

  /** Pre-walk door pick: only a compliant entrance may be selected. */
  function choosePlanEntrance(option: EntranceOption) {
    if (!option.compliant) return;
    setPlanEntranceId(option.entrance.id);
  }

  /** Mid-walk switch happens only after the user explicitly picks an alternative. */
  function chooseWalkEntrance(entranceId: string) {
    if (!guidance) return;
    setGuidance(commitEntrance(guidance, entranceId));
    setNotice('Entrance changed to your selected door.');
  }

  const position = guidance?.position;
  const positionName = position?.kind === 'place' ? network?.places.get(position.placeId)?.name :
    position?.kind === 'segment' ? network?.segments.get(position.edgeId)?.name +
      ' · ' + Math.round(position.fraction * 100) + '% from mapped start' : 'Unconfirmed location';

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
        <View style={styles.header}>
          <Text accessibilityRole="header" style={styles.brand}>TrailKind</Text>
          <Text style={styles.subtitle}>Offline accessible walks</Text>
          <Text style={styles.headerStatus}>{offline ? 'Offline mode' : 'Sample catalogue available'}</Text>
        </View>
        <View style={styles.content}>
          <Card title="Offline areas">
            <Text style={styles.body}>The sample catalogue uses synthetic maps. Saved areas and closures stay on this device.</Text>
            <Action label={offline ? 'Reconnect catalogue' : 'Work offline'} selected={offline} onPress={() => setOffline(!offline)} />
            {source.list().map(entry => {
              const local = regions.find(item => item.id === entry.id);
              return <View style={styles.region} key={entry.id}>
                <View style={styles.stack}>
                  <Text style={styles.label}>{entry.name}</Text>
                  <Text style={styles.muted}>{local ? 'Saved · revision ' + local.revision : 'Not downloaded'}</Text>
                </View>
                <View style={styles.row}>
                  {local ? <>
                    <Action label={regionId === local.id ? 'Area selected' : 'Open area'}
                      selected={regionId === local.id} disabled={busy || guidance !== null}
                      onPress={() => selectRegion(local)} />
                    <Action label="Remove area" disabled={busy || guidance?.regionId === local.id}
                      onPress={() => remove(local.id)} />
                    {entry.revision > local.revision && <Action label="Update area" disabled={offline || busy || guidance !== null}
                      onPress={() => download(entry.id)} />}
                  </> : <Action label="Download area" primary disabled={offline || busy || !storageReady}
                    onPress={() => download(entry.id)} />}
                </View>
              </View>;
            })}
          </Card>
          {(busy || notice) && <Text accessibilityLiveRegion="polite" style={styles.body}>
            {busy ? 'Reading or saving device data…' : notice}
          </Text>}
          {region && network && <>
            <Card title={region.name + ' map'}>
              <RegionMap network={network} route={mapRoute}
                position={position} blocked={activeIds}
                entrances={region.entrances ?? []}
                selectedEntranceId={guidance?.entranceId ?? planSelectedId}
                secondaryRoutes={alternativeRoutes} />
              <View style={styles.row}>
                <Text style={styles.muted}>Green route · amber dashed alternatives · amber doors · blue location · dashed closure</Text>
                <Text style={styles.muted}>{new Date(at).toISOString().slice(11, 16)} UTC sample time</Text>
              </View>
              <Action label="Advance sample clock by 15 minutes" disabled={busy} onPress={() => setAt(at + 15 * minute)} />
            </Card>
            <Card title={guidance ? 'Active walk' : 'Plan a walk'}>
              {guidance ? <View style={styles.stack}>
                <Text style={styles.label}>{'To ' + (network.places.get(guidance.destination)?.name ?? guidance.destination)}</Text>
                <Text accessibilityLiveRegion="polite" style={styles.body}>{positionName}</Text>
                {guidance.entranceId && <Text style={styles.muted}>
                  {'Entrance: ' + (region.entrances?.find(entrance => entrance.id === guidance.entranceId)?.name ?? guidance.entranceId)}
                </Text>}
              </View> : <>
                <Text style={styles.label}>From</Text>
                <View style={styles.row}>{destinations.map(place =>
                  <Action key={place.id} label={place.name} selected={origin === place.id} disabled={busy}
                    onPress={() => setOrigin(place.id)} />)}</View>
                <Text style={styles.label}>To</Text>
                <View style={styles.row}>{destinations.map(place =>
                  <Action key={place.id} label={place.name} selected={destination === place.id} disabled={busy}
                    onPress={() => chooseDestination(place.id)} />)}</View>
              </>}
              <Text style={styles.label}>Access profile</Text>
              <View style={styles.row}>{profiles.map(item =>
                <Action key={item.id} label={item.label} selected={item.id === profileId} disabled={busy}
                  onPress={() => chooseProfile(item.id)} />)}</View>
              {!guidance && entrancePlan && (
                <View style={styles.stack}>
                  <Text style={styles.label}>Destination entrances</Text>
                  {entrancePlan.options.map(option => (
                    <View key={option.entrance.id} style={styles.entranceRow}>
                      {option.compliant ? (
                        <View style={styles.row}>
                          <Action label={`${option.entrance.name} · ${Math.round(option.metres ?? 0)} m`}
                            selected={planSelectedId === option.entrance.id} disabled={busy}
                            onPress={() => choosePlanEntrance(option)} />
                        </View>
                      ) : (
                        <Text style={styles.label}>{option.entrance.name} · not usable for this profile and time</Text>
                      )}
                      <Text style={styles.muted}>{option.entrance.note}</Text>
                      {!option.compliant && option.blocks.map((reason, index) => (
                        <Text key={index} accessibilityLiveRegion="polite" style={styles.warning}>{reason.message}</Text>
                      ))}
                    </View>
                  ))}
                  {planRoute ? <RouteDetails result={planRoute} region={region} /> :
                    <Text accessibilityLiveRegion="polite" style={styles.warning}>
                      No entrance currently satisfies the approach and passage conditions. Withdraw a closure or change the profile or sample time.
                    </Text>}
                </View>
              )}
              {guidance && walkState?.kind === 'on-route' && <>
                {walkState.approachHelp && (
                  <View style={styles.approachBox}>
                    <Text accessibilityRole="header" style={styles.approachTitle}>Legal approach required</Text>
                    <Text accessibilityLiveRegion="polite" style={styles.body}>{walkState.approachHelp.message}</Text>
                    {walkState.approachHelp.steps.map((step, index) => (
                      <Text key={index} style={styles.muted}>{index + 1}. {step}</Text>
                    ))}
                  </View>
                )}
                <Text style={styles.muted}>Entrance: {walkState.entrance.name}</Text>
                <RouteDetails result={walkState.route} region={region} />
              </>}
              {guidance && walkState?.kind === 'choice-required' && (
                <View style={styles.stack}>
                  <View style={styles.issueBox}>
                    <Text accessibilityRole="header" style={styles.issueTitle}>
                      {walkState.selected ? `${walkState.selected.name} is no longer usable` : 'Choose an entrance'}
                    </Text>
                    {walkState.reasons.map((reason, index) => (
                      <Text key={index} accessibilityLiveRegion="polite" style={styles.warning}>{reason.message}</Text>
                    ))}
                    {walkState.blocked.map(({ arc, reasons }, index) => (
                      <Text key={`blocked-${index}`} style={styles.warning}>
                        {arc.edge.name} toward {network.places.get(arc.to)?.name ?? arc.to} ·{' '}
                        {reasons.map(reason => reason.message).join(' ')}
                      </Text>
                    ))}
                    <Text style={styles.body}>
                      Your committed entrance stays selected until you explicitly choose another compliant entrance below.
                    </Text>
                  </View>
                  {walkState.alternatives.length === 0 && (
                    <Text style={styles.warning}>No other entrance currently meets the approach and passage conditions.</Text>
                  )}
                  {walkState.alternatives.map(option => {
                    if (!option.route) return null;
                    const route = option.route;
                    return (
                      <View key={option.entrance.id} style={styles.choiceCard}>
                        <Text style={styles.label}>{option.entrance.name} · {Math.round(option.metres ?? 0)} m from here</Text>
                        <Text style={styles.muted}>{option.entrance.note}</Text>
                        <Action label={`Use ${option.entrance.name}`} primary disabled={busy}
                          onPress={() => chooseWalkEntrance(option.entrance.id)} />
                        <RouteDetails result={route} region={region} />
                      </View>
                    );
                  })}
                </View>
              )}
              {guidance && walkState?.kind === 'unavailable' && (
                <RouteDetails result={walkState.result} region={region} />
              )}
              {!guidance && !entrancePlan && classicResult && <RouteDetails result={classicResult} region={region} />}
              {guidance && !walkState && classicResult && <RouteDetails result={classicResult} region={region} />}
              {guidance ? <Action label="End walk" disabled={busy} onPress={() => setGuidance(null)} /> :
                startRoute && startRoute.legs.length > 0 &&
                <Action label="Start walk" primary disabled={busy} onPress={() => setGuidance(begin(startRoute))} />}
            </Card>
            {guidance && <Card title="Location samples">
              <Text style={styles.body}>Select a junction or a measured point on a segment. Routing starts from the projected position.</Text>
              <View style={styles.row}>{region.places.map(place =>
                <Action key={place.id} label={place.name} disabled={busy}
                  onPress={() => setGuidance(relocate(network, guidance, { x: place.x, y: place.y, accuracy: 3 }))} />)}</View>
              <View style={styles.row}>
                {region.segments.map(edge => {
                  const a = network.places.get(edge.from);
                  const b = network.places.get(edge.to);
                  if (!a || !b) return null;
                  return <Action key={edge.id} label={'Midpoint · ' + edge.name} disabled={busy}
                    onPress={() => setGuidance(relocate(network, guidance,
                      { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, accuracy: 3 }))} />;
                })}
                <Action label="Location unavailable" disabled={busy}
                  onPress={() => setGuidance(relocate(network, guidance, { x: 0, y: 0, accuracy: 90 }))} />
              </View>
            </Card>}
            <Card title="Field closures">
              <Text style={styles.body}>Close a segment or a specific entrance (door) and record the reason. Active closures recompute the walk and offer compliant alternatives.</Text>
              <View style={styles.row}>
                <Action label="Closure on segment" selected={closureTargetKind === 'segment'} disabled={busy}
                  onPress={() => setClosureTargetKind('segment')} />
                <Action label="Closure on entrance" selected={closureTargetKind === 'entrance'}
                  disabled={busy || (region.entrances?.length ?? 0) === 0}
                  onPress={() => setClosureTargetKind('entrance')} />
              </View>
              {closureTargetKind === 'segment' ? (
                <View style={styles.row}>{region.segments.map(edge =>
                  <Action key={edge.id} label={edge.name} selected={edgeId === edge.id} disabled={busy}
                    onPress={() => setEdgeId(edge.id)} />)}</View>
              ) : (
                <View style={styles.row}>{(region.entrances ?? []).map(entrance =>
                  <Action key={entrance.id} label={entrance.name} selected={entranceTargetId === entrance.id}
                    disabled={busy} onPress={() => setEntranceTargetId(entrance.id)} />)}</View>
              )}
              <TextInput accessibilityLabel="Closure reason" placeholder="Closure reason" placeholderTextColor="#596b62"
                style={styles.input} value={note} onChangeText={setNote} editable={!busy} maxLength={160} />
              <View style={styles.row}>{[15, 30, 60].map(duration =>
                <Action key={duration} label={duration + ' min'} selected={windowMinutes === duration} disabled={busy}
                  onPress={() => setWindowMinutes(duration)} />)}</View>
              <Action label={closureTargetKind === 'segment' ? 'Record segment closure' : 'Record entrance closure'}
                primary disabled={busy || !note.trim() ||
                  (closureTargetKind === 'segment' ? !edgeId : !entranceTargetId)}
                onPress={closureTargetKind === 'segment' ? addObservation : addEntranceObservation} />
              {observations.map(row => (
                <View key={row.id} style={styles.leg}>
                  <Text style={styles.label}>{network.segments.get(row.edgeId)?.name ?? row.edgeId} · {row.note}</Text>
                  <Text style={styles.muted}>
                    {active(row, at) ? 'Active' : at < row.startsAt ? 'Scheduled' : 'Expired'} · through{' '}
                    {new Date(row.endsAt).toISOString().slice(11, 16)} UTC
                  </Text>
                  <Action label="Withdraw closure" disabled={busy} onPress={() => withdraw(row.id)} />
                </View>
              ))}
              {entranceRecords.map(row => (
                <View key={row.id} style={styles.leg}>
                  <Text style={styles.label}>
                    {region.entrances?.find(entrance => entrance.id === row.entranceId)?.name ?? row.entranceId} · {row.note}
                  </Text>
                  <Text style={styles.muted}>
                    {windowActive(row.startsAt, row.endsAt, at) ? 'Active' : at < row.startsAt ? 'Scheduled' : 'Expired'} · through{' '}
                    {new Date(row.endsAt).toISOString().slice(11, 16)} UTC
                  </Text>
                  <Action label="Withdraw entrance closure" disabled={busy} onPress={() => withdrawEntrance(row.id)} />
                </View>
              ))}
            </Card>
          </>}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#f4f6ef' },
  page: { width: '100%', maxWidth: 660, alignSelf: 'center', paddingBottom: 36 },
  header: { backgroundColor: '#154838', padding: 24, paddingTop: 34, gap: 5 },
  brand: { fontSize: 34, fontWeight: '800', letterSpacing: -1, color: '#f5f9ea' },
  subtitle: { color: '#e2edde', fontSize: 16 },
  headerStatus: { marginTop: 10, fontSize: 14, fontWeight: '700', color: '#e0f2ae' },
  content: { padding: 14, gap: 12 },
  card: { backgroundColor: '#fff', borderColor: '#dbe4d9', borderWidth: 1,
    borderRadius: 16, padding: 15, gap: 10 },
  heading: { color: '#163b2e', fontWeight: '800', fontSize: 20 },
  body: { fontSize: 15, lineHeight: 21, color: '#253c32' },
  label: { fontSize: 15, fontWeight: '700', color: '#172e25' },
  muted: { color: '#456054', fontSize: 13, lineHeight: 18 },
  region: { borderTopWidth: 1, borderColor: '#dbe4d9', paddingTop: 10, gap: 7 },
  stack: { gap: 5 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
  action: { minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start',
    borderRadius: 10, backgroundColor: '#eaf0e5', borderColor: '#d7e3d4',
    borderWidth: 1, paddingHorizontal: 12, paddingVertical: 7 },
  chosen: { borderColor: '#1b5d47', backgroundColor: '#1b5d47' },
  actionText: { fontSize: 14, fontWeight: '600', color: '#193d30' },
  chosenText: { color: '#fff' },
  disabled: { opacity: 0.48 },
  pressed: { opacity: 0.75 },
  summary: { fontSize: 17, fontWeight: '800', color: '#165440' },
  warning: { fontSize: 15, lineHeight: 21, fontWeight: '700', color: '#863a29' },
  leg: { borderTopWidth: 1, borderColor: '#dbe4d9', paddingVertical: 8, gap: 3 },
  entranceRow: { borderTopWidth: 1, borderColor: '#dbe4d9', paddingTop: 8, gap: 4 },
  entranceUnavailable: { paddingVertical: 4 },
  approachBox: { backgroundColor: '#fdf3e3', borderColor: '#e3c98f', borderWidth: 1,
    borderRadius: 12, padding: 10, gap: 6 },
  approachTitle: { fontSize: 15, fontWeight: '800', color: '#7c4a12' },
  issueBox: { backgroundColor: '#fbeee9', borderColor: '#e0b3a4', borderWidth: 1,
    borderRadius: 12, padding: 10, gap: 6 },
  issueTitle: { fontSize: 16, fontWeight: '800', color: '#863a29' },
  choiceCard: { borderTopWidth: 1, borderColor: '#dbe4d9', paddingTop: 8, gap: 6 },
  input: { padding: 10, borderColor: '#aebfb3', borderWidth: 1, borderRadius: 10,
    color: '#253c32', minHeight: 44, fontSize: 15 },
});
