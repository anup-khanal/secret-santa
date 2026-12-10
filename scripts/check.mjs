import { derange, parseNameList } from "../draw.js";
import {
  formatClaim,
  formatRecovery,
  generateIdentity,
  openLockbox,
  openQuick,
  parseClaim,
  parseRecovery,
  sealLockbox,
  sealQuick,
} from "../crypto.js";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const names = parseNameList("Anup\nMaya, Sam\nPriya");
assert(names.join() === "Anup,Maya,Sam,Priya", "parse names");

let threw = false;
try { parseNameList("A\na"); } catch { threw = true; }
assert(threw, "duplicate names");

for (let round = 0; round < 200; round += 1) {
  const draw = derange(names, [["Anup", "Maya"], ["Maya", "Anup"]]);
  assert(draw, "draw exists");
  const receivers = new Set(draw.map((pair) => pair.receiver));
  assert(receivers.size === names.length, "everyone is chosen once");
  for (const pair of draw) {
    assert(pair.giver !== pair.receiver, `${pair.giver} drew themselves`);
    assert(!(pair.giver === "Anup" && pair.receiver === "Maya"), "exclusion Anup");
    assert(!(pair.giver === "Maya" && pair.receiver === "Anup"), "exclusion Maya");
  }
}

assert(derange(["A", "B", "C"], [["A", "B"], ["B", "A"], ["A", "C"], ["C", "A"]]) === null, "impossible draw");

const duo = derange(["A", "B"]);
assert(duo[0].receiver === "B" && duo[1].receiver === "A", "two people swap");

// Only one valid draw exists (a single ring), which random tries almost never hit.
const ring = ["A", "B", "C", "D", "E", "F", "G", "H"];
const ringAvoid = [];
ring.forEach((giver, index) => {
  ring.forEach((receiver, other) => {
    if (other !== (index + 1) % ring.length && other !== index) ringAvoid.push([giver, receiver]);
  });
});
const forced = derange(ring, ringAvoid);
assert(forced, "constrained draw is still found");
forced.forEach((pair, index) => assert(pair.receiver === ring[(index + 1) % ring.length], "constrained draw follows the ring"));

const payload = { v: 1, event: "Tree", giver: "Anup", receiver: "Priya" };
const quick = await sealQuick(payload);
const opened = await openQuick(quick);
assert(opened.receiver === "Priya" && opened.giver === "Anup", "quick seal");

const maya = await generateIdentity("Maya");
const anup = await generateIdentity("Anup");
const claim = formatClaim(maya);
assert(parseClaim(`please ${claim} thanks`).name === "Maya", "claim parse");
const hinted = parseClaim(formatClaim({ ...maya, hint: "  Size M,\n dark chocolate  " }));
assert(hinted.hint === "Size M, dark chocolate", "claim carries a cleaned hint");
assert(parseClaim(claim).hint === "", "claim without a hint");
const recovery = formatRecovery(maya.jwk);
assert(parseRecovery(recovery).d === maya.jwk.d, "recovery parse");

const token = await sealLockbox({
  rawPub: maya.rawPub,
  keyId: maya.keyId,
  payload: { v: 2, event: "Tree", giver: "Maya", receiver: "Sam" },
});
const unlocked = await openLockbox(token, maya.jwk);
assert(unlocked.payload.receiver === "Sam", "lockbox opens for owner");

let blocked = false;
try {
  await openLockbox(token, anup.jwk);
} catch {
  blocked = true;
}
assert(blocked, "lockbox stays shut for everyone else");

console.log("draw and envelope checks passed");
