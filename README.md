# Need for Speed: ProStreet — static recompilation

An experimental, from-scratch **static recompilation** of the 2007 PC game *Need for Speed: ProStreet*. The game's x86 code is lifted to C, compiled for native and WebAssembly targets, and runs on a hand-written Win32 / Direct3D 9 / D3DX HLE runtime.

<img width="1642" height="911" alt="ProStreet running in a browser" src="https://github.com/user-attachments/assets/8e898882-bb85-4f7c-ac73-a1ad06defed2" />

## Play or contribute

- **Play the hosted build:** no game copy is required.
- **Contribute to development:** you must own a legal copy of *Need for Speed: ProStreet*. Game-derived files stay local and are git-ignored.

This repository contains no game code, game data, shaders, or Microsoft DLLs.

> Not affiliated with or endorsed by Electronic Arts. *Need for Speed* and *ProStreet* are trademarks of Electronic Arts Inc.

## Status

- **Browser:** playable with WebGPU. Menus, cars, tracks, audio, saves, and Race Day are working.
- **Native:** boots headlessly. The interactive window and native audio are still in progress.

See [`docs/milestones.md`](docs/milestones.md) for detailed status and verification commands.

Known limitations:

- Full builds need roughly 10–15 GB of RAM. Use `J=2` or `J=4` on lower-memory systems.
- Extended Career progression, some physics edge cases, and certain track transitions are still being tested.

## Development setup

Requirements: Linux x86-64, Python 3.10+ with `capstone` and `pefile`, Node.js 20+, and [WASI SDK 24](https://github.com/WebAssembly/wasi-sdk/releases/tag/wasi-sdk-24) under `deps/wasi-sdk` for the WebAssembly build. `naga-cli` is optional for shader validation.

```bash
git clone https://github.com/uvindusl/nfsprostree-recompile.git
cd nfsprostree-recompile
pip install capstone pefile
```

Place your unpacked executable at `artifacts/nfs.exe.unpacked`, link your game directory, and verify the image:

```bash
ln -s "/path/to/Need for Speed ProStreet" game
export PROSTREET_HEADER_IMAGE="/path/to/Need for Speed ProStreet/nfsps.exe"
python3 scripts/verify_target.py artifacts/nfs.exe.unpacked
scripts/lift_boot.sh artifacts/nfs.exe.unpacked
```

### Browser build

```bash
scripts/build_wasm.sh
cd web
npm ci
node build.mjs
cd ..
node web/tools/serve-prostreet.mjs --port 8080
```

Open `http://localhost:8080/` in a WebGPU-capable browser.

### Native build

```bash
STRICT=1 scripts/build_runtime.sh
scripts/run_boot.sh artifacts/nfs.exe.unpacked 60
```

## How it works

- **`lifter/tools/`** translates x86 machine code into ANSI C shards.
- **`lifter/runtime/`** provides the Win32, Direct3D 9, and D3DX emulation layer.
- **`web/`** hosts the WebAssembly build with WebGPU rendering, Web Audio, and OPFS saves.

## Repository layout

| Path | Description |
|---|---|
| `lifter/tools/` | x86 → C lifter and shader tools |
| `lifter/runtime/` | Native C runtime and HLE layer |
| `web/` | Browser host, renderer, audio, and build scripts |
| `scripts/` | Build, verification, and run helpers |
| `tests/` | Unit and integration tests |
| `docs/` | Design notes, milestones, and roadmaps |
| `artifacts/` | Local unpacked executable (not committed) |
| `out/` | Local build outputs (not committed) |

## Credits

- Based on [th0mk/nfsu2-web](https://github.com/th0mk/nfsu2-web) (MIT) and Talha Müderrisoğlu's static recompilation work.
- Inspired by [N64: Recompiled](https://github.com/N64Recomp/N64Recomp) and [XenonRecomp](https://github.com/hedge-dev/XenonRecomp).
- Parts of this project were developed with AI coding assistants.

Third-party attributions are listed in [`THIRD_PARTY.md`](THIRD_PARTY.md).

## License

MIT — see [`LICENSE`](LICENSE).
