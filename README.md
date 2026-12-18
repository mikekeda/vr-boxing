# VR Boxing Workout

Boxing fitness for Meta Quest 3, in the browser: punch pads to the beat, dodge, and train jabs, hooks and uppercuts. No install, no account.

**Play: https://vr.mkeda.me** — open it in the Quest Browser and press **Enter VR**.

## How to play

- **Blue pads = left hand, red = right.** The number is the punch: 1 jab, 2 cross, 3/4 hooks, 5/6 uppercuts.
- The pad shows the punch: **facing you** = straight, **turned sideways** = hook from the outside, **tilted down** = uppercut from below.
- Punch fast and on the beat for **PERFECT**; hard for **POWER**.
- **Striped bar**: duck. **Purple wall**: lean your head the way the arrow points.
- **Footprints** on the floor show the stance. **B/Y** pauses, **A/X** starts or resumes.

Safety: clear about 2 × 2 m, set your boundary, use the wrist straps, don't lock your elbows.

## Develop

```bash
npm install
```

```bash
npm test
```

```bash
npm run serve
```

Then open http://localhost:8765: **Desktop demo** (a bot plays) or **Desktop practice** (keyboard: F/J straight, D/K hook, C/M uppercut, Space duck, Q/E slip). Add `?emulate=1&auto=1&limit=60` to run the real VR code in Meta's headset emulator.

```bash
npm run build
```

builds `dist/`, the files the web server serves. `dist/` is committed: rebuild before committing changes to the game.

**On the Quest over Wi-Fi** (VR needs https): make a self-signed certificate once, then serve `dist/` and open `https://<your computer's IP>:8443` on the headset.

```bash
mkdir -p tools/certs && openssl req -x509 -newkey rsa:2048 -nodes -days 365 -subj /CN=vr-boxing-dev -keyout tools/certs/key.pem -out tools/certs/cert.pem
```

```bash
python3 tools/serve.py 8443 0.0.0.0 --root dist --https
```

When the page comes from this dev server, every VR workout is recorded to `recordings/` (never on a public site). `node tools/replay.mjs` explains the newest one. How it all works: [docs/DESIGN.md](docs/DESIGN.md).

## License

MIT. Third-party code (three.js, IWER, gl-matrix: MIT; webxr-layers-polyfill: Apache-2.0) is listed in [THIRD_PARTY_LICENSES.txt](THIRD_PARTY_LICENSES.txt). Not affiliated with Meta.
