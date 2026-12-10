const MAX_PEOPLE = 100;
const MAX_NAME = 40;

export function normalizeName(name) {
  return String(name).trim().replace(/\s+/g, " ").toLowerCase();
}

export function parseNameList(text) {
  const seen = new Set();
  const names = [];
  for (const part of String(text).split(/[\n,]+/)) {
    const display = part.trim().replace(/\s+/g, " ");
    if (!display) continue;
    if (display.length > MAX_NAME) {
      throw new Error(`“${display.slice(0, 24)}…” is too long. Keep each name under ${MAX_NAME} characters.`);
    }
    const key = normalizeName(display);
    if (seen.has(key)) {
      throw new Error(`“${display}” is on the list twice.`);
    }
    seen.add(key);
    names.push(display);
  }
  if (names.length > MAX_PEOPLE) {
    throw new Error(`Keep the list to ${MAX_PEOPLE} people.`);
  }
  return names;
}

function randomBelow(max) {
  if (max <= 1) return 0;
  const limit = Math.floor(0x100000000 / max) * max;
  const buffer = new Uint32Array(1);
  let value = 0;
  do {
    crypto.getRandomValues(buffer);
    value = buffer[0];
  } while (value >= limit);
  return value % max;
}

function shuffle(items) {
  const copy = items.slice();
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const swap = randomBelow(index + 1);
    [copy[index], copy[swap]] = [copy[swap], copy[index]];
  }
  return copy;
}

/**
 * Uniform draw among permutations where nobody is assigned themselves
 * and nobody is assigned a person in `avoidPairs` (directed).
 * Returns null when no such draw exists.
 */
export function derange(names, avoidPairs = []) {
  if (!Array.isArray(names) || names.length < 2) {
    throw new Error("Add at least two people.");
  }

  const forbidden = new Map(names.map((name) => [normalizeName(name), new Set([normalizeName(name)])]));
  for (const pair of avoidPairs) {
    if (!pair || pair.length < 2) continue;
    const from = normalizeName(pair[0]);
    const to = normalizeName(pair[1]);
    if (forbidden.has(from) && forbidden.has(to)) forbidden.get(from).add(to);
  }

  for (const name of names) {
    const blocked = forbidden.get(normalizeName(name));
    const choices = names.some((candidate) => !blocked.has(normalizeName(candidate)));
    if (!choices) return null;
  }

  for (let attempt = 0; attempt < 20000; attempt += 1) {
    const receivers = shuffle(names);
    const valid = names.every((giver, index) => !forbidden.get(normalizeName(giver)).has(normalizeName(receivers[index])));
    if (!valid) continue;
    return names.map((giver, index) => ({ giver, receiver: receivers[index] }));
  }
  // Heavily constrained lists can defeat random tries even when a draw exists.
  return searchDraw(names, forbidden);
}

/**
 * Randomized backtracking: settles every valid-but-unlikely draw, and
 * returns null only when no draw exists at all.
 */
function searchDraw(names, forbidden) {
  const options = new Map(names.map((giver) => [
    giver,
    shuffle(names.filter((receiver) => !forbidden.get(normalizeName(giver)).has(normalizeName(receiver)))),
  ]));
  const order = shuffle(names).sort((a, b) => options.get(a).length - options.get(b).length);
  const taken = new Set();
  const chosen = new Map();
  let steps = 0;

  function place(index) {
    if (index === order.length) return true;
    if ((steps += 1) > 200000) return false;
    const giver = order[index];
    for (const receiver of options.get(giver)) {
      if (taken.has(receiver)) continue;
      taken.add(receiver);
      chosen.set(giver, receiver);
      if (place(index + 1)) return true;
      taken.delete(receiver);
    }
    return false;
  }

  if (!place(0)) return null;
  return names.map((giver) => ({ giver, receiver: chosen.get(giver) }));
}
