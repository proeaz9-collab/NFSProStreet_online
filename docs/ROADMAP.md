# Roadmap: ProStreet Reborn (Browser + Seamless Online Multiplayer)

> This document defines the engineering roadmap to take *Need for Speed: ProStreet* from its current bootable state to a fully playable web experience with **seamless drop-in Career & Race Day online multiplayer**.

---

## Where We Are Now

```
x86 → C lift ✅           56,140 functions lifted across 64 shards (+ 4,950 diabolus)
Runtime build ✅          compiles clean with -Werror (STRICT=1)
Imports bound ✅          371/371 across 15 Win32 DLLs
Shader pipeline ✅        591/591 D3D9 → WGSL, all pass naga validation
D3D9 HLE ✅               device, dynamic vertex buffers, textures, states, swrast
D3DX Effects ✅           all 34 effects parsed & bound from .rsrc / .HEAVEN
WebAssembly build ✅      compiles to ~100 MB .wasm module (wasm32-wasip1-threads)
WebGPU Renderer ✅        draws in browser with dynamic vertex pulling & uniform buffers
Web Audio Engine ✅       AudioWorklet mixer streaming 44.1 kHz sound (1.26M+ samples)
Web Landing Page ✅       ProStreet welcome portal & direct launcher live at localhost:8080/
Game flow (Browser) ✅    intro movies, profile creation (OPFS), main menu, car select, race boot
Offline verification ✅   headless scripted runner & software rasterizer (.ppm dumps)

Current Front 🟡          Multi-race transitions, AEMS engine sound lifting, & Online drop-in
Primary Goal 🏆           Playable in Browser with Seamless Drop-In Online Multiplayer
```

---

## Star Feature: Seamless Drop-In Online Multiplayer (Career & Race Day)

Rather than relying on legacy disconnected LAN menus with manual IP addresses, the browser port implements a **modern drop-in online multiplayer architecture**:

```mermaid
flowchart TD
    A["Player enters Career / Race Day Event\n(e.g., Chicago Grip 1)"] --> B["Hook Event Trigger in Memory\n(Detects Track ID & Event ID)"]
    B --> C["WebSocket Matchmaker\n({ event: 'CHICAGO_GRIP', car: 'EVO_X' })"]
    C --> D{"Are other online players\nentering this event?"}
    D -->|Yes| E["Spawn Real Online Players\non Starting Grid"]
    D -->|No / Empty Slots| F["Fill remaining slots with AI"]
    E --> G["Live Race: 60Hz Vehicle State Sync\n(Position, Steering, Collisions, Smoke)"]
    F --> G
```

### Core Architecture:
1. **Event Hooking in Guest Memory**:
   - When a player selects an event in Career or Race Day, the runtime detects the active `event_id` and `track_id` in memory before `FeEventMatchup.fng` and the 3D scene load.
2. **WebSocket Event Rooms (`web/src/net/`)**:
   - The browser's network worker automatically subscribes to an active room for that track session:
     ```json
     {
       "type": "join_event",
       "room": "EVENT_CHICAGO_GRIP_01",
       "player": "Ryan Cooper",
       "car": "LANCEREVOX",
       "tune": "..."
     }
     ```
3. **Grid Slot Injection (`roam_game.c` / `roam_core.c`)**:
   - Rather than populating all grid slots with local AI, remote online players are spawned directly onto the starting grid alongside you.
4. **Dynamic Grid Filling**:
   - If fewer human players are queueing for that event, offline AI cars fill the empty slots seamlessly so players never wait.
5. **60 Hz Live Vehicle Sync**:
   - Position `(X, Y, Z)` & Orientation `(Pitch, Yaw, Roll)`
   - Velocity, acceleration, and RPM
   - Steering angle and suspension compression
   - Nitrous flames, tire smoke, and collision response

---

## Current Identified Issues & Technical Blockers

| Issue | Impact | Path to Resolution |
|---|---|---|
| **Multi-Race Transition / Unloader** | Finishing Race 1 and entering Race 2/3 from `FEHubOnline.fng` can overflow the 4 GB WASM memory limit. | Ensure track streamer unmounts previous track geometry and frees guest heap blocks between events. |
| **Authentic Engine Audio (AEMS)** | Calls to dynamic x86 AEMS sound banks are skipped; car RPM revs, tire screech, and DJ speech are basic or missing. | Dump sound banks with `PROSTREET_AEMS_DUMP=1` and lift them via `scripts/lift_aems.py` into native C shards. |
| **Discipline-Specific Mechanics** | Specialized events need validation beyond Grip/Circuit. | Implement and verify Drag staging/burnout mini-game, Drift angle scoring multiplier, and Speed Challenge highway streaming. |
| **`artifacts/nfs.exe.unpacked` Dependency** | Lifter and boot scripts currently default to an unpacked memory image. | Update lifter and `mem_load_pe()` to directly read the retail `game/nfsps.exe` (or embed static data in WASM). |
| **Browser Gamepad Input** | The browser launch page maps standard controllers onto the existing DirectInput keyboard mailbox. | Add a native DirectInput gamepad device for analog steering and triggers. |

---

## Planned Feature Roadmap

### Phase 1: In-Browser Career & Race Day Multi-Race Flow ✅ COMPLETED
- [x] Boot game in browser with WebGPU and Web Audio.
- [x] Host ProStreet welcome landing page with one-click play at `localhost:8080/`.
- [x] Complete post-race sequence: Finish Line → Results (`FeEventMatchup.fng`) → Rewards (`FePostRaceRewards.fng`) → Hub (`FEHubOnline.fng`).
- [x] Multi-race loading across events (Grip, Sector Shootout, Time Attack) with TrackStreamer pool fixes and bounded memory.
- [x] Career save persistence (prize money, car repairs, unlocked stages) in OPFS across browser reloads.
- [x] Save import / export toolbar in browser UI.

### Phase 2: Seamless Drop-In Online Multiplayer (Current Front 🏆)
- [ ] Wire event-based room discovery in `web/src/net/index.ts`.
- [ ] Implement grid slot injection in `web/runtime/web/runtime/roam_game.c`.
- [ ] Live 60 Hz vehicle state replication (position, rotation, steering, smoke).
- [ ] Hybrid AI backfill for unpopulated grid slots.

### Phase 3: Authentic AEMS Engine & Tire Audio
- [ ] Lift relocatable x86 AEMS sound module banks using `scripts/lift_aems.py`.
- [ ] Stream authentic engine RPM curves, turbo blow-offs, tire screeching, and speech through the AudioWorklet.

### Phase 3: Seamless Drop-In Online Multiplayer
- [ ] Wire event-based room discovery in `web/src/net/index.ts`.
- [ ] Implement grid slot injection in `web/runtime/web/runtime/roam_game.c`.
- [ ] Live 60 Hz vehicle state replication (position, rotation, steering, smoke).
- [ ] Hybrid AI backfill for unpopulated grid slots.

### Phase 4: All Racing Disciplines & Physics
- [ ] **Drag Mode**: Staging line trigger, burnout tire heating, and manual clutch/shifting.
- [ ] **Drift Mode**: Drift angle scoring calculation and multiplier tracking.
- [ ] **Speed Challenge**: High-speed highway streamer stability and rollover physics.

### Phase 5: Web Community & Platform Features
- [ ] **Gamepad & Controller Support**: DualShock, Xbox, and generic gamepad support with analog triggers and stick steering.
- [ ] **Car Blueprint & Tuning Sharing**: Export and import car blueprints (Autosculpt, liveries, performance stages) between players.
- [ ] **Global Online Leaderboards**: Best lap times, top speed in Speed Challenge, and drift scores synced to the web backend.
- [ ] **Spectator / Replay Mode**: Ability to watch live Race Day showdowns from trackside cameras.
- [ ] **Zero-Unpack Build Pipeline**: Direct retail `nfsps.exe` support with zero manual dumping tools required.

---

## Critical Path Summary

```mermaid
flowchart LR
    A["In-Browser Playable\n(Done ✅)"] --> B["Multi-Race Flow\n(Phase 1 🟡)"]
    B --> C["AEMS Engine Audio\n(Phase 2)"]
    B --> D["Seamless Online Races\n(Phase 3 🏆)"]
    C --> E["Drag/Drift Modes\n(Phase 4)"]
    D --> F["Leaderboards & Blueprints\n(Phase 5)"]
    E --> G["Full ProStreet Reborn\n🌐 🎮"]
    F --> G
```
