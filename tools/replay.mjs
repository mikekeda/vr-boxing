// Replays a recorded headset session through the game rules and explains every missed pad.
//   node tools/replay.mjs                 -> newest recording in recordings/
//   node tools/replay.mjs <file>          -> that recording (.boxrec or .boxrec.gz)
//   node tools/replay.mjs <file> --pads   -> also list every pad
// Writes the full analysis next to the recording as <name>.report.json.
import { readFileSync, readdirSync, writeFileSync, statSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeRecording } from '../src/core/recording.js';
import { analyzeRecording } from '../src/sim/analyze.js';
import { RULES_VERSION } from '../src/core/game.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
let file = args.find((a) => !a.startsWith('--'));
if (!file) {
  const dir = join(root, 'recordings');
  let list = [];
  try { list = readdirSync(dir).filter((f) => /\.boxrec(\.gz)?$/.test(f)).map((f) => join(dir, f)); } catch { /* none */ }
  if (!list.length) { console.error('No recordings yet (recordings/ is empty). Play a workout first.'); process.exit(1); }
  file = list.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
}
let bytes = readFileSync(file);
if (file.endsWith('.gz')) bytes = gunzipSync(bytes);
const rec = decodeRecording(bytes);
const A = analyzeRecording(rec);
// a recording made under older rules gets a separate what-if report, so the original isn't overwritten
const reportName = file.replace(/\.boxrec(\.gz)?$/, (rec.header.rules || 1) < RULES_VERSION ? `.whatif-rules-v${RULES_VERSION}.report.json` : '.report.json');
writeFileSync(reportName, JSON.stringify(A, null, 2));

const h = A.header;
console.log(`\nRecording: ${file.split('/').pop()}`);
console.log(`  ${h.mode} · ${h.created} · ${h.planParams?.workout} / ${h.planParams?.difficulty} / ${h.planParams?.stance} · ${h.frames} frames · ended: ${h.endReason}`);
if (A.error) { console.log('\n' + A.error); process.exit(0); }
const t = A.totals;
console.log(`\nPads: ${t.pads}   hits: ${t.hits} (${Math.round((100 * t.hits) / Math.max(1, t.pads))}%)`);
if ((rec.header.rules || 1) < RULES_VERSION) console.log(`NOTE: recorded under game rules v${rec.header.rules || 1}; this replay applies the current rules (v${RULES_VERSION}), so results differ from what happened in the headset.`);
if (A.replayMatchesRecording.compared) console.log(`Replay identical to what happened in the headset: ${A.replayMatchesRecording.identical}/${A.replayMatchesRecording.compared} pads`);
console.log('\nWhy pads were missed:');
for (const [k, v] of Object.entries(t.verdicts).sort((a, b) => b[1] - a[1])) if (k !== 'hit') console.log(`  ${String(v).padStart(4)}  ${k}`);
if (A.whatIf.trustEstimatedPoses) console.log(`\nWhat if the game used the Quest's estimated poses: ${A.whatIf.trustEstimatedPoses.hits} hits (now ${t.hits})`);
console.log('\nTracking (during play):');
for (const [hand, T] of Object.entries(A.tracking)) {
  console.log(`  ${hand.padEnd(5)}  no pose ${T.noPosePct}% · estimated ${T.estimatedPct}% · lost while moving fast ${T.lostWhenFastPct}% · ${T.lostEpisodes} dropouts (median ${T.medianLostMs} ms, longest ${T.longestLostMs} ms)`);
}
const F = A.frames;
console.log(`\nFrames: ~${F.medianFps} fps · ${F.over30ms} frames over 30 ms (worst ${F.worstMs} ms) · music clock jumps ${F.clockJumps} (biggest ${F.biggestClockJumpMs} ms)`);
console.log('\nWhere you stood vs. where the pads were set up (+forward / +right, cm; turn in degrees):');
for (const p of A.position) {
  console.log(`  ${p.segment.padEnd(14)} forward ${String(p.forwardCm).padStart(4)} (range ${p.mostBackCm}..${p.mostForwardCm}) · side ${String(p.sideCm).padStart(4)} · turn ${String(p.turnDeg).padStart(4)}°`);
}
const show = args.includes('--pads') ? A.pads : A.pads.filter((p) => p.result !== 'hit').slice(0, 25);
console.log(`\n${args.includes('--pads') ? 'All pads' : 'Missed pads (first 25; --pads for all)'}:`);
console.log('  time   pad  hand   result   closest  at(ms)  speed  peak  dir(need)  lost  verdict');
for (const p of show) {
  console.log(`  ${p.hitTime.toFixed(1).padStart(6)} ${String(p.num).padStart(3)}  ${p.hand.padEnd(5)}  ${p.result.padEnd(7)}  ${String(p.closestCm ?? '-').padStart(5)}cm  ${String(p.atOffsetMs ?? '-').padStart(5)}  ${String(p.speedAtClosest).padStart(5)}  ${String(p.peakSpeed).padStart(4)}  ${String(p.dirCos ?? '-').padStart(5)}(${p.dirNeeded})  ${String(p.lostFramesNearContact).padStart(4)}  ${p.verdict}${p.reason ? ' [' + p.reason + ']' : ''}`);
}
console.log(`\nFull report: ${reportName.split('/').pop()}\n`);
