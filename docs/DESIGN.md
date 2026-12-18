# How VR Boxing works

## Workouts

Warm-up → rounds with rest breaks → cool-down: Quick ~6 min, Standard ~12 min, Long ~22 min. Levels change the tempo, how far away pads appear (6 / 5 / 4.25 m), the minimum punch speed and the combos. Settings and history live in the browser's local storage; **Export history** saves a copy.

## Pads

- **Placement.** After "stand tall" (height and heading) comes a reach check: hold out a jab, and pad distances scale with it. On the beat a straight pad is a little inside your jab's full reach (aim through the target), so the glove meets it about 20 cm before full extension, and a punch thrown a little early still reaches it. Hooks and uppercuts sit where those punches naturally land.
- **Following you.** Pads are placed relative to where you are now: they follow your head slowly (about a second) into your stance and as you move around, ignore a lean into a punch, and lock in place half a second before the beat. The footprints stay at the starting spot.
- **Flight.** Pads and obstacles fly at one constant speed (2.5 m/s, every level) all the way to the beat, so your eyes can read when they'll arrive (a pad that slows down looks like it arrives early, and slow pads pile up in front of you). An unhit pad stops within 12 cm after the beat.
- **Hits.** A glove also hits a pad it meets up to 50 ms before the pad gets there (about 12 cm), too quick for the eye to see; a straight still lands thrown up to about 130 ms early. Timing is graded from when the glove touches the pad: PERFECT within 90 ms of the beat, GREAT within 180 ms.
- **Misses say why:** TOO EARLY (a good punch that would have hit the pad where it is on the beat), TOO SHORT, WRONG HAND, TOO SLOW, or which punch was wanted.

## Common VR boxing mistakes this game handles

| Problem | What the game does |
|---|---|
| Fast punches pass through targets between frames | Swept hit test along the fist's path, not just its current position |
| Slow taps count as punches | Minimum fist speed, measured as the peak over the last 80 ms |
| Pulling the hand back through a pad counts | Punch direction must match the pad (straight / hook / uppercut) |
| Hooks scored with straight pushes | Hook pads sit outside the guard, so only a real looping hook reaches them moving inward |
| Sensor jitter or a resting guard hand triggers hits | Velocity measured over ≥ 20 ms, and the fist must really travel ≥ 5 cm toward the pad |
| Tracking loss / controller re-appears elsewhere | "Estimated" poses are ignored; jumps faster than any human hand are treated as glitches |
| Pads fly into your face or guard | Pads pass the strike point on the beat and stop within 12 cm, then fade out |
| Elbow injuries from hyper-extension | Straight pads are placed from your measured jab reach; the hit registers well before lock-out |
| Targets at the wrong height or direction | Calibration measures your eye height, position and heading at each start and resume |
| Music and targets drift apart | The game clock follows the audio output clock, smoothed per frame |
| Game keeps running with the headset off | Pauses on focus loss / headset removal / re-centre; resuming recalibrates and clears pads that are too close |
| Stutter when the first pad appears | All shaders are compiled at load; pads, effects and buttons are pooled |
| One bug freezes the headset view | Errors are caught per frame; the game pauses and shows a message instead of freezing |
| Old and new files mixed after an update | Every built file has a content hash in its name (serve `index.html` with `Cache-Control: no-cache`) |

## Session recordings

Served by `tools/serve.py` (localhost or a home-network address), every VR workout is saved to `recordings/` when it ends (results, END, or leaving VR): head and controller poses every frame, including the Quest's "estimated" poses, tracking flags, clocks and every hit and miss. A public site never records. Recordings are git-ignored: they are your body-motion data.

`node tools/replay.mjs [file] [--pads]` re-runs a session through the current rules, checks the replay matches the headset, and explains each missed pad (tracking lost, stopped short, passed beside, wrong direction, too slow, wrong hand, no punch). It also reports tracking dropouts, frame rate, music-clock jumps and how far you drifted, and writes a JSON report next to the recording.

## Tests

`npm test`: unit tests of the rules, plus full-workout simulations in which a simulated boxer (human-like punch motion, arm-reach limits, timing and aim errors, tracking glitches, frame-rate jitter and stalls, a boxing stance and moving around the room) plays against the real game rules.

## Project layout

- `src/core/`: game rules (no graphics; fully tested): workout generator, hit detection, scoring, calibration, recordings.
- `src/sim/`: simulated boxer and harness used by tests, the desktop demo and the emulator.
- `src/app/`: WebXR app: scene, pads, HUD and menus, audio, controller input.
- `vendor/`: three.js and Meta's IWER emulator (`npm run vendor` refreshes them from `node_modules`).
- `tools/`: build, dev server, recording replay.
