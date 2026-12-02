# TrailKind

TrailKind is a small Expo app for planning and following accessible walks on a locally saved street network. The areas, field conditions and coordinates are synthetic. The app replays local metre-based fixes through the same projection and routing logic used by the location controls. It does not request device GPS permissions.

## Run

Use Node 22.14 or later.

```sh
npm install
npm run typecheck
npm test
npm run build
npm start
```

Scan the Expo QR code on a device with a matching SDK 54 client or start an emulator. `npm run web` runs the same screen in a browser. `npm run build` exports the web bundle to `dist`. Dependency installation uses the npm registry. After installation, the route tests need no service or network.

## Try a walk

1. Download Riverside from the sample catalogue. Select the Tram stop and Library with the Manual wheelchair profile. The initial route should show Platform walk, East ramp and Library walk, for 109 m. Switch to Gentler slopes to see a route via Meadow bend and a signal crossing.
2. Select Work offline, return to Manual wheelchair, and start the walk. Pick Midpoint · East ramp in Location samples. Guidance should show the remaining half of East ramp toward Upper landing and then Library walk.
3. In Field closures, choose East ramp, enter a reason, select 15 min, and record it. The route stops at the current position and shows the closure reason. The map and route list give no reverse guidance. Use the Upper landing fix to verify a new legal start. Alternatively, stay at the midpoint and advance the clock 15 minutes so the closure expires and forward guidance resumes.
4. Return to the Tram stop fix with the closure still active to use the meadow detour. Withdraw the closure to restore the ramp route. End the walk, download Pine Grove after re-enabling the catalogue, and reopen both saved areas offline.
5. The Library has three entrances: **Library Main entrance** (step-free, wide automatic door; legal approach only along Library walk from Upper landing, 109 m from the Tram stop), **South signal entrance** (approach only across the signal Library crossing from Signal corner, 162 m via the ramp and Courtyard path), and **Market-side door** (one step and 76 cm width plus a marked crossing, so the Manual wheelchair profile cannot enter it independently). The plan always picks the shortest compliant entrance; equal lengths are broken by the stable entrance id, so repeated plans are identical.
6. Start the default Main-entrance walk and pick Midpoint · East ramp. In Field closures switch the target to **Closure on entrance**, choose Library Main entrance, enter `Main door locked`, select 15 min and record. Guidance stops on the mid-ramp position, names the closure reason, and lists the still-compliant South signal entrance with its 114 m route (ramp suffix → Courtyard path → Library crossing). The committed Main entrance does not change until you press **Use South signal entrance**; advancing the clock 15 minutes lets the Main entrance reopen and its 60.5 m remaining route resume.
7. With no closure active, start the Main-entrance walk and choose the **Library** location sample (the door coordinate itself). Guidance detects that the coordinate was reached without the mandated approach and explains the legal re-entry: walk Library walk back to Upper landing and return along Library walk to the Main door (80 m corrective route). Choosing the South signal entrance at the same coordinate instead requires the crossing out to Signal corner and back (112 m).

The source is embedded for repeatable download and connection-loss demonstrations. Work offline gates that source. Downloaded maps and field records are stored in AsyncStorage. The active walk and controlled clock reset when the app restarts, and stored closure windows continue to refer to the same synthetic clock timeline. The default clock is June 16, 2025 at 10:00 UTC.

## Routing contracts

- Grades are signed in the mapped forward direction and negate on permitted reverse arcs. Surface, signal, physical breaks and closures are hard restrictions. The shortest legal distance wins.
- Field closures have half-open windows, begin inclusive and end exclusive. The baseline evaluates the whole route at the current clock reading and recomputes on location, profile and observation changes.
- A fix can locate a junction, a fraction inside a segment, or an unconfirmed position. Interior starts can only use legally traversable remaining portions, including direction restrictions. Full closures at the current segment suspend directions until there is a valid position or the closure ends.
- Saved areas are self-contained. Observations are attached to a particular area revision and segment ID. Field records survive region removal.
- A destination may declare multiple **entrances** (doors). Each entrance is a separate terminal with its own mandatory approach (`approachEdgeId` + `approachDirection`, the final route arc) and doorway passage conditions (steps, clear width, automatic opening) checked against the profile's independent-entry requirements, plus optional time-windowed entrance closures. All of these must hold together; reaching the destination/door coordinate by another arc never completes arrival at that entrance.
- Initial planning ranks every entrance by `(compliant first, metres, entrance id)` and selects the first compliant one; the ordering is a pure function of the data and clock, so equal-length ties always resolve identically.
- An active walk is bound to an explicitly committed `entranceId`. Recomputation never switches it automatically: when the committed entrance loses compliance the session returns the reason and the ranked still-compliant alternatives with routes from the current position, and the walk changes entrance only after an explicit user choice (`commitEntrance`). If the traveller is at the door coordinate without the mandated approach, the planner returns the legal leave-and-return route and the session explains how to enter lawfully.
- Entrance closures are stored separately from segment observations (`trailkind.entrance-closures.v1`) and are scoped to an area revision and entrance id; downloaded region validation rejects entrances whose approach direction is not mapped.
