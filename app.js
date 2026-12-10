import { derange, normalizeName, parseNameList } from "./draw.js";
import {
  MAX_HINT,
  base64UrlToBytes,
  cleanHint,
  bytesToBase64Url,
  decodeInvite,
  encodeInvite,
  envelopeVersion,
  fingerprint,
  formatClaim,
  formatRecovery,
  generateIdentity,
  openLockbox,
  openQuick,
  parseClaim,
  parseRecovery,
  rawPublicFromJwk,
  sealLockbox,
  sealQuick,
} from "./crypto.js";

const KEY_STORE = "secret-santa.keys.v1";
const SOUND_KEY = "secret-santa.sound";
const WIZARD_KEY = "secret-santa.wizard.v1";
const PARTY_KEY = "secret-santa.party.v1";

const views = {
  home: document.querySelector("#view-home"),
  blind: document.querySelector("#view-blind"),
  party: document.querySelector("#view-party"),
  join: document.querySelector("#view-join"),
  gift: document.querySelector("#view-gift"),
};

const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
let toastTimer = 0;
let confettiFrame = 0;
let coverReveal = () => {};
let audioContext;

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  Object.entries(attrs).forEach(([key, value]) => {
    if (value == null || value === false) return;
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key === "value") node.value = value;
    else if (key === "checked") node.checked = true;
    else if (key === "hidden") node.hidden = true;
    else if (key.startsWith("on") && typeof value === "function") node.addEventListener(key.slice(2).toLowerCase(), value);
    else node.setAttribute(key, value === true ? "" : String(value));
  });
  for (const child of [].concat(children)) {
    if (child == null) continue;
    node.append(child.nodeType ? child : document.createTextNode(String(child)));
  }
  return node;
}

function toast(message) {
  const node = document.querySelector("#toast");
  node.hidden = false;
  node.textContent = message;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    node.hidden = true;
  }, 2200);
}

async function copyText(value, message = "Copied") {
  try {
    await navigator.clipboard.writeText(value);
    toast(message);
  } catch {
    const area = el("textarea", { class: "sr-only" });
    area.value = value;
    document.body.append(area);
    area.focus();
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    toast(ok ? message : "Select the link and copy it by hand");
  }
}

function appUrl(hashPath) {
  const url = new URL(window.location.href);
  url.search = "";
  url.hash = hashPath.startsWith("#") ? hashPath : `#${hashPath}`;
  return url.toString();
}

function readHash() {
  const raw = window.location.hash.startsWith("#") ? window.location.hash.slice(1) : window.location.hash;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function show(name, moveFocus) {
  Object.entries(views).forEach(([key, node]) => {
    node.hidden = key !== name;
  });
  stopConfetti();
  if (name !== "gift") coverReveal = () => {};
  if (!moveFocus) return;
  const heading = views[name].querySelector("h1");
  if (heading) heading.focus();
}

function loadJson(storage, key) {
  try {
    return JSON.parse(storage.getItem(key) || "null");
  } catch {
    return null;
  }
}

function loadKeys() {
  return loadJson(localStorage, KEY_STORE) || {};
}

function saveKeyRecord(record) {
  const all = loadKeys();
  all[record.id] = record;
  localStorage.setItem(KEY_STORE, JSON.stringify(all));
}

function recordsForName(name) {
  return Object.values(loadKeys()).filter((record) => normalizeName(record.name) === normalizeName(name));
}

function cleanEvent(value) {
  const event = String(value || "").trim().replace(/\s+/g, " ");
  if (event.length > 60) throw new Error("Keep the event name under 60 characters.");
  return event || "Secret Santa";
}

function readDetails(prefix) {
  const budget = String(document.querySelector(`#${prefix}-budget`).value || "").trim().replace(/\s+/g, " ").slice(0, 30);
  const raw = document.querySelector(`#${prefix}-date`).value || "";
  const date = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : "";
  return { budget, date };
}

function fillDetails(prefix, source) {
  document.querySelector(`#${prefix}-budget`).value = source?.budget || "";
  document.querySelector(`#${prefix}-date`).value = source?.date || "";
}

function formatDate(iso) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso || "")) return "";
  const [year, month, day] = iso.split("-").map(Number);
  return new Date(year, month - 1, day).toLocaleDateString(undefined, {
    weekday: "short", month: "short", day: "numeric",
  });
}

function detailChips({ budget, date }) {
  const items = [];
  if (budget) items.push(el("li", { text: `Budget: ${budget}` }));
  if (date) items.push(el("li", { text: `Exchange: ${formatDate(date)}` }));
  return items.length ? el("ul", { class: "details" }, items) : null;
}

function detailLines({ budget, date }) {
  const lines = [];
  if (budget) lines.push(`Budget: ${budget}`);
  if (date) lines.push(`Gift exchange: ${formatDate(date)}`);
  return lines;
}

function messageFor(envelopes, event, blind, details = {}) {
  const lines = blind
    ? [
      event,
      ...detailLines(details),
      "",
      "Your Secret Santa envelope is locked to the phone that claimed your name.",
      "Open only your own link.",
      "",
    ]
    : [
      event,
      ...detailLines(details),
      "",
      "Open only your own link, and open it when you're alone.",
      "",
    ];
  envelopes.forEach((envelope) => {
    lines.push(envelope.giver, envelope.url, "");
  });
  return lines.join("\n");
}

function download(filename, text) {
  const blob = new Blob([text], { type: "text/plain" });
  const url = URL.createObjectURL(blob);
  const link = el("a", { href: url, download: filename });
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

async function shareOrCopy(name, url, blind) {
  const text = blind
    ? `${name}, your Secret Santa envelope is locked to you:\n${url}`
    : `${name}, your Secret Santa envelope:\n${url}`;
  if (navigator.share) {
    try {
      await navigator.share({ title: "Secret Santa", text });
      return;
    } catch (error) {
      if (error && error.name === "AbortError") return;
    }
  }
  await copyText(url, `Copied ${name}'s link`);
}

function renderEnvelopes(list, envelopes, blind) {
  list.replaceChildren();
  envelopes.forEach((envelope) => {
    const link = el("input", { class: "link-box", readonly: "readonly", hidden: true });
    link.value = envelope.url;
    const actions = el("div", { class: "actions" }, [
      el("button", {
        class: "btn",
        type: "button",
        text: "Copy link",
        onclick: () => copyText(envelope.url, `Copied ${envelope.giver}'s link`),
      }),
      el("button", {
        class: "btn-ghost",
        type: "button",
        text: "Share",
        onclick: () => shareOrCopy(envelope.giver, envelope.url, blind),
      }),
      el("button", {
        class: "text-btn",
        type: "button",
        text: "Show link",
        onclick: () => {
          link.hidden = !link.hidden;
        },
      }),
    ]);
    const card = el("li", { class: "env-card" }, [
      el("div", {}, [
        el("strong", { text: envelope.giver }),
        el("small", { text: blind ? "Locked to their phone" : "Send without opening" }),
      ]),
      actions,
      link,
    ]);
    list.append(card);
  });
}

function bindExclusions(mount, namesInput) {
  const items = [];
  const from = el("select", { "aria-label": "Person who shouldn't buy" });
  const to = el("select", { "aria-label": "Person they shouldn't buy for" });
  const mutual = el("input", { type: "checkbox", checked: "checked" });
  const list = el("ul", { class: "chips" });
  const hint = el("p", { class: "error", hidden: true });

  function currentNames() {
    try {
      hint.hidden = true;
      return parseNameList(namesInput.value);
    } catch (error) {
      hint.hidden = false;
      hint.textContent = error.message;
      return null;
    }
  }

  function fill(select, names) {
    const previous = select.value;
    select.replaceChildren(el("option", { value: "", text: "Choose" }));
    names.forEach((name) => select.append(el("option", { value: name, text: name })));
    if (names.includes(previous)) select.value = previous;
  }

  function renderChips() {
    list.replaceChildren();
    items.forEach((item, index) => {
      list.append(el("li", {}, [
        document.createTextNode(item.mutual ? `${item.from} ⇄ ${item.to}` : `${item.from} → ${item.to}`),
        el("button", {
          type: "button",
          text: "Remove",
          onclick: () => {
            items.splice(index, 1);
            renderChips();
          },
        }),
      ]));
    });
  }

  function refresh() {
    const names = currentNames();
    if (!names) return;
    fill(from, names);
    fill(to, names);
    for (let index = items.length - 1; index >= 0; index -= 1) {
      if (!names.includes(items[index].from) || !names.includes(items[index].to)) items.splice(index, 1);
    }
    renderChips();
  }

  mount.append(
    el("p", {}, [el("strong", { text: "Keep anybody apart?" }), " Couples, or anyone who shouldn't buy for each other."]),
    el("div", { class: "ex-row" }, [
      from,
      el("span", { text: "doesn't buy for" }),
      to,
      el("button", {
        class: "btn-ghost",
        type: "button",
        text: "Add",
        onclick: () => {
          const names = currentNames();
          if (!names.includes(from.value) || !names.includes(to.value)) {
            toast("Choose two people from the list");
            return;
          }
          if (normalizeName(from.value) === normalizeName(to.value)) {
            toast("Everyone is already kept from drawing themselves");
            return;
          }
          items.push({ from: from.value, to: to.value, mutual: mutual.checked });
          renderChips();
        },
      }),
    ]),
    el("label", { class: "check" }, [mutual, "And the other way around"]),
    list,
    hint,
  );
  namesInput.addEventListener("input", refresh);
  refresh();

  return {
    refresh,
    blocks() {
      return items.map((item) => ({ ...item }));
    },
    load(next) {
      items.splice(0, items.length, ...next.map((item) => ({ ...item })));
      refresh();
    },
    pairs() {
      const pairs = [];
      items.forEach((item) => {
        pairs.push([item.from, item.to]);
        if (item.mutual) pairs.push([item.to, item.from]);
      });
      return pairs;
    },
  };
}

function presentMarkup() {
  return el("div", { class: "present", "aria-hidden": "true" }, [
    el("div", { class: "lid" }, [el("div", { class: "bow" })]),
    el("div", { class: "box" }, [
      el("div", { class: "ribbon-v" }),
      el("div", { class: "ribbon-h" }),
    ]),
  ]);
}

function renderReveal(payload, { sample = false } = {}) {
  show("gift", false);
  const root = document.querySelector("#gift-root");
  const name = el("span", { class: "reveal-name", text: payload.receiver, hidden: true });
  const wrap = el("div", { class: "unwrap" });
  const again = el("button", { class: "btn btn-block", type: "button", text: "Unwrap it" });
  const hint = cleanHint(payload.hint);
  const hintCard = hint
    ? el("div", { class: "hint-card", hidden: true }, [
      el("strong", { text: `A hint from ${payload.receiver}` }),
      el("p", { text: hint }),
    ])
    : null;
  wrap.append(
    ...[
      sample ? el("p", { class: "sample-flag", text: "Sample unwrap — nobody was assigned" }) : null,
      el("p", { class: "giver-line", text: sample ? "This is what an envelope feels like." : `${payload.giver}, this one is yours.` }),
      presentMarkup(),
      el("p", { class: "reveal-kicker", text: payload.event || "Secret Santa" }),
      el("h1", { tabindex: "-1" }, ["You're the Secret Santa for ", name]),
      el("p", { text: "Time to find something they'll love." }),
      detailChips(payload),
      hintCard,
      again,
    ].filter(Boolean),
  );
  root.replaceChildren(wrap);

  const open = () => {
    name.hidden = false;
    if (hintCard) hintCard.hidden = false;
    wrap.classList.remove("is-shaking");
    wrap.classList.add("is-open");
    again.hidden = true;
    playJingle();
    if (!reduceMotion) burst();
  };
  const cover = () => {
    name.hidden = true;
    if (hintCard) hintCard.hidden = true;
    wrap.classList.remove("is-open", "is-shaking");
    again.hidden = false;
    again.textContent = "Unwrap it again";
    stopConfetti();
  };
  coverReveal = cover;
  again.addEventListener("click", open);

  if (reduceMotion) open();
  else {
    wrap.classList.add("is-shaking");
    window.setTimeout(open, 900);
  }
}

function renderLocked(token) {
  show("gift", false);
  const root = document.querySelector("#gift-root");
  const input = el("textarea", { spellcheck: "false", placeholder: "Paste the recovery code from the phone that claimed this name" });
  const error = el("p", { class: "error", hidden: true });
  root.replaceChildren(
    el("div", { class: "lock-mark", "aria-hidden": "true", text: "🎁" }),
    el("h1", { tabindex: "-1", text: "This envelope is locked." }),
    el("p", { text: "It opens on the phone that claimed this name, or with the private recovery code from that claim. The person who made the draw cannot open it." }),
    el("form", {
      onsubmit: async (event) => {
        event.preventDefault();
        error.hidden = true;
        try {
          const jwk = parseRecovery(input.value);
          const { payload } = await openLockbox(token, jwk);
          if (!payload || typeof payload.receiver !== "string") throw new Error("empty");
          const rawPub = rawPublicFromJwk(jwk);
          const keyId = await fingerprint(rawPub);
          saveKeyRecord({
            id: bytesToBase64Url(keyId),
            name: payload.giver,
            jwk,
            pub: bytesToBase64Url(rawPub),
          });
          renderReveal(payload);
        } catch {
          error.hidden = false;
          error.textContent = "That recovery code doesn't open this envelope.";
        }
      },
    }, [
      el("label", {}, ["Recovery code", input]),
      error,
      el("button", { class: "btn btn-block", type: "submit", text: "Open with recovery code" }),
    ]),
  );
}

function renderBroken() {
  show("gift", false);
  document.querySelector("#gift-root").replaceChildren(
    el("h1", { tabindex: "-1", text: "This link is torn." }),
    el("p", { text: "It doesn't look like a complete envelope. Ask for the link again, and make sure nothing got cut off." }),
  );
}

async function openGift(token) {
  try {
    const version = envelopeVersion(token);
    if (version === 1) {
      const payload = await openQuick(token);
      if (!payload || typeof payload.receiver !== "string" || typeof payload.giver !== "string") throw new Error("empty");
      renderReveal(payload);
      return;
    }
    if (version === 2) {
      const packed = base64UrlToBytes(token);
      const id = bytesToBase64Url(packed.slice(1, 9));
      const record = loadKeys()[id];
      if (!record) {
        renderLocked(token);
        return;
      }
      const { payload } = await openLockbox(token, record.jwk);
      if (!payload || typeof payload.receiver !== "string") throw new Error("empty");
      renderReveal(payload);
      return;
    }
  } catch {
    renderBroken();
    return;
  }
  renderBroken();
}

function setBlindStep(step) {
  ["1", "2", "3"].forEach((number) => {
    document.querySelector(`#blind-step-${number}`).hidden = number !== String(step);
    document.querySelector(`#blind-steps [data-step="${number}"]`).classList.toggle("on", number === String(step));
  });
  const heading = document.querySelector(`#blind-step-${step} h1`);
  if (heading) heading.focus();
}

function loadWizard() {
  return loadJson(sessionStorage, WIZARD_KEY);
}

function saveWizard(wizard) {
  sessionStorage.setItem(WIZARD_KEY, JSON.stringify(wizard));
}

function renderRoster(wizard) {
  const roster = document.querySelector("#roster");
  const claims = readClaims(document.querySelector("#claims").value);
  const byName = new Map();
  const conflicts = new Set();
  claims.filter((claim) => !claim.invalid).forEach((claim) => {
    const key = normalizeName(claim.name);
    const earlier = byName.get(key);
    if (earlier && bytesToBase64Url(earlier.rawPub) !== bytesToBase64Url(claim.rawPub)) conflicts.add(key);
    byName.set(key, claim);
  });
  roster.replaceChildren();
  let ready = 0;
  const waiting = [];
  wizard.names.forEach((name) => {
    const key = normalizeName(name);
    const claimed = byName.has(key);
    const clash = conflicts.has(key);
    if (claimed && !clash) ready += 1;
    if (!claimed) waiting.push(name);
    roster.append(el("li", {}, [
      el("span", { text: name }),
      el("span", {
        class: clash ? "conflict" : claimed ? "ok" : "wait",
        text: clash ? "Two different codes" : claimed ? (byName.get(key).hint ? "Claimed · hint" : "Claimed") : "Waiting",
      }),
    ]));
  });
  document.querySelector("#roster-count").textContent = `${ready} of ${wizard.names.length} claimed`;
  const reminder = document.querySelector("#copy-reminder");
  reminder.hidden = waiting.length === 0 || waiting.length === wizard.names.length;
  reminder.dataset.names = JSON.stringify(waiting);
  const strangers = claims.filter((claim) => !claim.invalid && !wizard.names.some((name) => normalizeName(name) === normalizeName(claim.name)));
  return { byName, strangers, conflicts };
}

function readClaims(text) {
  const claims = [];
  for (const match of String(text).matchAll(/SSCLAIM1\.[A-Za-z0-9_-]*/g)) {
    try {
      claims.push({ ...parseClaim(match[0]), code: match[0] });
    } catch {
      claims.push({ invalid: true, line: match[0] });
    }
  }
  return claims;
}

function setupBlind() {
  const form = document.querySelector("#guest-form");
  const namesInput = document.querySelector("#guest-names");
  const exclusions = bindExclusions(document.querySelector("#blind-ex"), namesInput);
  const guestError = document.querySelector("#guest-error");
  const sealError = document.querySelector("#seal-error");

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    guestError.hidden = true;
    try {
      const names = parseNameList(namesInput.value);
      if (names.length < 2) throw new Error("Add at least two people.");
      const wizard = {
        event: cleanEvent(document.querySelector("#event-name").value),
        eventInput: document.querySelector("#event-name").value,
        namesText: namesInput.value,
        names,
        avoid: exclusions.pairs(),
        blocks: exclusions.blocks(),
        claimsText: loadWizard()?.claimsText || "",
        sealed: null,
        ...readDetails("blind"),
      };
      wizard.invite = encodeInvite({
        v: 1, event: wizard.event, names: wizard.names, avoid: wizard.avoid, budget: wizard.budget, date: wizard.date,
      });
      saveWizard(wizard);
      showBlindCollect(wizard);
    } catch (error) {
      guestError.hidden = false;
      guestError.textContent = error.message;
    }
  });

  document.querySelector("#copy-invite").addEventListener("click", () => {
    copyText(document.querySelector("#invite-url").value, "Invite link copied");
  });

  document.querySelector("#edit-guests").addEventListener("click", () => {
    const wizard = loadWizard();
    if (wizard && document.querySelector("#claims").value.trim()) {
      const ok = window.confirm("Changing the guest list means everyone needs the new invite link. Continue?");
      if (!ok) return;
    }
    if (wizard) {
      document.querySelector("#event-name").value = wizard.eventInput || "";
      namesInput.value = wizard.namesText || wizard.names.join("\n");
      exclusions.load(wizard.blocks || []);
      fillDetails("blind", wizard);
    }
    setBlindStep(1);
  });

  document.querySelector("#claims").addEventListener("input", () => {
    const wizard = loadWizard();
    if (!wizard) return;
    wizard.claimsText = document.querySelector("#claims").value;
    saveWizard(wizard);
    renderRoster(wizard);
  });

  document.querySelector("#seal").addEventListener("click", () => sealDraw());
  document.querySelector("#copy-reminder").addEventListener("click", (event) => {
    const wizard = loadWizard();
    if (!wizard) return;
    const waiting = JSON.parse(event.currentTarget.dataset.names || "[]");
    const text = [
      `${wizard.event}: still waiting on ${waiting.join(", ")}.`,
      "Open the invite on your own phone, tap your name, and send back your claim code:",
      appUrl(`/join/${wizard.invite}`),
    ].join("\n");
    copyText(text, "Reminder copied");
  });
  document.querySelector("#copy-all-sealed").addEventListener("click", () => {
    const wizard = loadWizard();
    if (!wizard?.sealed) return;
    copyText(messageFor(wizard.sealed, wizard.event, true, wizard), "All envelopes copied");
  });
  document.querySelector("#download-sealed").addEventListener("click", () => {
    const wizard = loadWizard();
    if (!wizard?.sealed) return;
    download("secret-santa-envelopes.txt", messageFor(wizard.sealed, wizard.event, true, wizard));
  });
  document.querySelector("#reseal").addEventListener("click", async () => {
    const ok = window.confirm("Links you already sent will still open the old names. Send only the new set. Draw again?");
    if (!ok) return;
    await sealDraw();
  });
}

function showBlindCollect(wizard) {
  show("blind", false);
  document.querySelector("#invite-url").value = appUrl(`/join/${wizard.invite}`);
  document.querySelector("#claims").value = wizard.claimsText || "";
  renderRoster(wizard);
  setBlindStep(wizard.sealed ? 3 : 2);
  if (wizard.sealed) renderEnvelopes(document.querySelector("#sealed-list"), wizard.sealed, true);
}

async function sealDraw() {
  const wizard = loadWizard();
  const error = document.querySelector("#seal-error");
  error.hidden = true;
  if (!wizard) {
    setBlindStep(1);
    return;
  }
  const claims = readClaims(document.querySelector("#claims").value);
  if (claims.some((claim) => claim.invalid)) {
    error.hidden = false;
    error.textContent = "One of those lines isn't a complete claim code.";
    return;
  }
  const { byName, strangers, conflicts } = renderRoster(wizard);
  if (conflicts.size) {
    const who = wizard.names.filter((name) => conflicts.has(normalizeName(name)));
    error.hidden = false;
    error.textContent = `${who.join(", ")} sent two different claim codes. Keep only the one from the phone they'll open the envelope on.`;
    return;
  }
  if (strangers.length) {
    error.hidden = false;
    error.textContent = `${strangers[0].name} isn't on this guest list.`;
    return;
  }
  const missing = wizard.names.filter((name) => !byName.has(normalizeName(name)));
  if (missing.length) {
    error.hidden = false;
    error.textContent = `Still waiting on ${missing.join(", ")}.`;
    return;
  }
  const pairs = derange(wizard.names, wizard.avoid);
  if (!pairs) {
    error.hidden = false;
    error.textContent = "Those exclusions don't leave a valid draw. Two people would have to buy for the same person. Remove a pairing or add another guest.";
    return;
  }
  const button = document.querySelector("#seal");
  button.disabled = true;
  button.textContent = "Sealing…";
  try {
    const sealed = [];
    for (const pair of pairs) {
      const claim = byName.get(normalizeName(pair.giver));
      const keyId = await fingerprint(claim.rawPub);
      const token = await sealLockbox({
        rawPub: claim.rawPub,
        keyId,
        payload: {
          v: 2,
          event: wizard.event,
          giver: pair.giver,
          receiver: pair.receiver,
          budget: wizard.budget || "",
          date: wizard.date || "",
          hint: byName.get(normalizeName(pair.receiver)).hint || "",
        },
      });
      sealed.push({ giver: pair.giver, url: appUrl(`/gift/${token}`) });
    }
    wizard.sealed = sealed;
    wizard.claimsText = document.querySelector("#claims").value;
    saveWizard(wizard);
    renderEnvelopes(document.querySelector("#sealed-list"), sealed, true);
    setBlindStep(3);
  } catch {
    error.hidden = false;
    error.textContent = "The seals couldn't be made in this browser. Try an up-to-date phone or computer.";
  } finally {
    button.disabled = false;
    button.textContent = "Seal the draw";
  }
}

function setupParty() {
  const namesInput = document.querySelector("#party-names");
  const exclusions = bindExclusions(document.querySelector("#party-ex"), namesInput);
  const error = document.querySelector("#party-error");
  document.querySelector("#party-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    error.hidden = true;
    try {
      const names = parseNameList(namesInput.value);
      if (names.length < 2) throw new Error("Add at least two people.");
      const party = {
        event: cleanEvent(document.querySelector("#party-event").value),
        namesText: namesInput.value,
        avoid: exclusions.pairs(),
        ...readDetails("party"),
      };
      const pairs = derange(names, party.avoid);
      if (!pairs) throw new Error("Those exclusions don't leave a valid draw. Two people would have to buy for the same person. Remove a pairing or add another guest.");
      const envelopes = [];
      for (const pair of pairs) {
        const token = await sealQuick({
          v: 1, event: party.event, giver: pair.giver, receiver: pair.receiver, budget: party.budget, date: party.date,
        });
        envelopes.push({ giver: pair.giver, url: appUrl(`/gift/${token}`) });
      }
      party.envelopes = envelopes;
      sessionStorage.setItem(PARTY_KEY, JSON.stringify(party));
      showPartyResults(party);
    } catch (caught) {
      error.hidden = false;
      error.textContent = caught.message || "Those envelopes couldn't be sealed.";
    }
  });
  document.querySelector("#copy-all-party").addEventListener("click", () => {
    const party = loadJson(sessionStorage, PARTY_KEY);
    if (!party?.envelopes) return;
    copyText(messageFor(party.envelopes, party.event, false, party), "All envelopes copied");
  });
  document.querySelector("#download-party").addEventListener("click", () => {
    const party = loadJson(sessionStorage, PARTY_KEY);
    if (!party?.envelopes) return;
    download("secret-santa-envelopes.txt", messageFor(party.envelopes, party.event, false, party));
  });
  document.querySelector("#party-again").addEventListener("click", () => {
    const ok = window.confirm("This throws away the links on this screen. Anyone who already opened one saw the old draw. Continue?");
    if (!ok) return;
    sessionStorage.removeItem(PARTY_KEY);
    showPartyForm();
  });
  document.querySelector("#party-forget").addEventListener("click", () => {
    sessionStorage.removeItem(PARTY_KEY);
    document.querySelector("#party-names").value = "";
    showPartyForm();
    toast("Envelopes forgotten on this device");
  });
}

function showPartyForm() {
  document.querySelector("#party-form-wrap").hidden = false;
  document.querySelector("#party-results").hidden = true;
}

function showPartyResults(party) {
  document.querySelector("#party-form-wrap").hidden = true;
  document.querySelector("#party-results").hidden = false;
  renderEnvelopes(document.querySelector("#party-list"), party.envelopes, false);
}

function renderJoin(token) {
  show("join", false);
  const root = document.querySelector("#join-root");
  let invite;
  try {
    invite = decodeInvite(token);
  } catch {
    root.replaceChildren(
      el("h1", { tabindex: "-1", text: "This invite didn't survive the trip." }),
      el("p", { text: "Ask for a fresh invite link." }),
    );
    return;
  }

  const pick = el("div", { class: "name-buttons" });
  invite.names.forEach((name) => {
    const existing = recordsForName(name)[0];
    pick.append(el("button", {
      class: existing ? "btn-ghost" : "btn btn-block",
      type: "button",
      text: existing ? `${name} · claimed on this phone` : name,
      onclick: async () => {
        if (pick.dataset.busy === "1") return;
        pick.dataset.busy = "1";
        try {
          await showClaim(invite, name, existing || null);
        } finally {
          pick.dataset.busy = "0";
        }
      },
    }));
  });
  root.replaceChildren(...[
    el("p", { class: "kicker", text: invite.event }),
    el("h1", { tabindex: "-1", text: "Tap your name." }),
    detailChips(invite),
    el("p", { text: "Do this on your own phone. A key stays here so your envelope can open later. Send the claim code back, and keep the recovery code to yourself." }),
    pick,
  ].filter(Boolean));
}

async function showClaim(invite, name, existing) {
  const root = document.querySelector("#join-root");
  const identity = existing
    ? null
    : await generateIdentity(name);
  if (identity) {
    saveKeyRecord({
      id: bytesToBase64Url(identity.keyId),
      name,
      jwk: identity.jwk,
      pub: bytesToBase64Url(identity.rawPub),
    });
  }
  const record = existing || {
    id: bytesToBase64Url(identity.keyId),
    name,
    jwk: identity.jwk,
    pub: bytesToBase64Url(identity.rawPub),
  };
  const rawPub = base64UrlToBytes(record.pub);
  let claim = formatClaim({ name: record.name, rawPub, hint: record.hint });
  const recovery = formatRecovery(record.jwk);
  const claimBox = el("textarea", { readonly: "readonly" });
  claimBox.value = claim;
  const hintBox = el("textarea", {
    class: "hint-input",
    maxlength: String(MAX_HINT),
    placeholder: "Size M, loves dark chocolate, no more mugs please",
  });
  hintBox.value = record.hint || "";
  const counter = el("small", { class: "counter" });
  const updateClaim = () => {
    record.hint = cleanHint(hintBox.value);
    counter.textContent = `${hintBox.value.length}/${MAX_HINT}`;
    claim = formatClaim({ name: record.name, rawPub, hint: record.hint });
    claimBox.value = claim;
    saveKeyRecord(record);
  };
  hintBox.addEventListener("input", updateClaim);
  counter.textContent = `${hintBox.value.length}/${MAX_HINT}`;
  const savedNames = Object.keys(loadKeys()).length;
  const recoveryBox = el("textarea", { readonly: "readonly" });
  recoveryBox.value = recovery;
  root.replaceChildren(...[
    el("p", { class: "kicker", text: invite.event }),
    el("h1", { tabindex: "-1", text: `You're in, ${name}.` }),
    el("p", { text: existing
      ? "This phone already holds your key. Copy the same claim code back if the organizer still needs it."
      : "Your key is saved on this phone. Copy the claim code into the group. It does not reveal who you will buy for." }),
    savedNames > 1 ? el("div", { class: "warn", text: "More than one name is claimed on this phone. Those envelopes can all be opened here, so claim only yourself." }) : null,
    el("label", {}, [
      "Gift hint for your Santa (optional)",
      hintBox,
      counter,
    ]),
    el("p", { class: "fine", text: "Your hint rides inside the claim code, so whoever collects codes can read it. Your Santa sees it when they unwrap." }),
    el("label", {}, ["Claim code — send this back", claimBox]),
    el("button", {
      class: "btn btn-block",
      type: "button",
      text: "Copy claim code",
      onclick: () => copyText(claim, "Claim code copied"),
    }),
    el("div", { class: "secret" }, [
      el("strong", { text: "Recovery code — keep this private" }),
      el("p", { text: "Save it in your notes if you might open the envelope on another phone. Don't send it with your claim." }),
      recoveryBox,
      el("button", {
        class: "btn-ghost btn-block",
        type: "button",
        text: "Copy recovery code",
        onclick: () => copyText(recovery, "Recovery code copied"),
      }),
    ]),
    el("p", {}, [
      el("button", {
        class: "text-btn",
        type: "button",
        text: "Choose a different name",
        onclick: () => renderJoin(encodeInvite({ v: 1, ...invite })),
      }),
      " ",
      el("button", {
        class: "text-btn",
        type: "button",
        text: "Remove this key from this phone",
        onclick: () => {
          const all = loadKeys();
          delete all[record.id];
          localStorage.setItem(KEY_STORE, JSON.stringify(all));
          toast("Key removed from this phone");
          renderJoin(encodeInvite({ v: 1, ...invite }));
        },
      }),
    ]),
  ].filter(Boolean));
  const heading = root.querySelector("h1");
  if (heading) heading.focus();
}

function burst() {
  const canvas = document.querySelector("#confetti");
  const context = canvas.getContext("2d");
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.floor(window.innerWidth * ratio);
  canvas.height = Math.floor(window.innerHeight * ratio);
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  const colors = ["#e60012", "#1f8a4c", "#f0b429", "#2f80ed", "#ff6b8a"];
  const pieces = Array.from({ length: 120 }, () => ({
    x: window.innerWidth / 2,
    y: window.innerHeight * 0.42,
    vx: (Math.random() - 0.5) * 16,
    vy: Math.random() * -14 - 3,
    g: 0.28,
    s: 6 + Math.random() * 7,
    r: Math.random() * Math.PI,
    vr: (Math.random() - 0.5) * 0.3,
    c: colors[Math.floor(Math.random() * colors.length)],
  }));
  let frame = 0;
  const tick = () => {
    context.clearRect(0, 0, window.innerWidth, window.innerHeight);
    pieces.forEach((piece) => {
      piece.vy += piece.g;
      piece.x += piece.vx;
      piece.y += piece.vy;
      piece.r += piece.vr;
      context.save();
      context.translate(piece.x, piece.y);
      context.rotate(piece.r);
      context.globalAlpha = Math.max(1 - frame / 130, 0);
      context.fillStyle = piece.c;
      context.fillRect(-piece.s / 2, -piece.s / 4, piece.s, piece.s / 2);
      context.restore();
    });
    frame += 1;
    if (frame < 140) confettiFrame = window.requestAnimationFrame(tick);
  };
  window.cancelAnimationFrame(confettiFrame);
  tick();
}

function stopConfetti() {
  window.cancelAnimationFrame(confettiFrame);
  const canvas = document.querySelector("#confetti");
  canvas.width = 0;
  canvas.height = 0;
}

function playJingle() {
  if (localStorage.getItem(SOUND_KEY) !== "on") return;
  const Context = window.AudioContext || window.webkitAudioContext;
  if (!Context) return;
  audioContext = audioContext || new Context();
  if (audioContext.state === "suspended") audioContext.resume();
  const notes = [659.25, 659.25, 659.25, 523.25, 659.25, 783.99, 392];
  const start = audioContext.currentTime + 0.04;
  notes.forEach((frequency, index) => {
    const osc = audioContext.createOscillator();
    const gain = audioContext.createGain();
    osc.type = "triangle";
    osc.frequency.value = frequency;
    const at = start + index * 0.16;
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(0.07, at + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.18);
    osc.connect(gain);
    gain.connect(audioContext.destination);
    osc.start(at);
    osc.stop(at + 0.2);
  });
}

function renderSound() {
  const on = localStorage.getItem(SOUND_KEY) === "on";
  const button = document.querySelector("#sound");
  button.setAttribute("aria-pressed", on ? "true" : "false");
  button.textContent = on ? "Jingle on" : "Jingle off";
}

function makeSnow() {
  const root = document.querySelector("#snow");
  const count = reduceMotion ? 16 : 42;
  for (let index = 0; index < count; index += 1) {
    const flake = document.createElement("span");
    flake.className = "flake";
    flake.style.left = `${Math.random() * 100}%`;
    flake.style.setProperty("--s", `${4 + Math.random() * 7}px`);
    flake.style.setProperty("--t", `${9 + Math.random() * 12}s`);
    flake.style.setProperty("--delay", `${-Math.random() * 16}s`);
    root.append(flake);
  }
}

const BULB_COLORS = ["#e60012", "#f0b429", "#1f8a4c", "#2f80ed", "#ff6b8a", "#fff4cc"];
const SVG_NS = "http://www.w3.org/2000/svg";

function svg(tag, attrs = {}) {
  const node = document.createElementNS(SVG_NS, tag);
  Object.entries(attrs).forEach(([key, value]) => node.setAttribute(key, String(value)));
  return node;
}

function makeLights() {
  const root = document.querySelector("#lights");
  const width = Math.max(root.clientWidth, 320);
  const count = Math.max(6, Math.round(width / 58));
  const step = width / count;
  const canvas = svg("svg", { viewBox: `0 0 ${width} 46`, preserveAspectRatio: "none" });
  let wire = "M0 4";
  for (let index = 0; index < count; index += 1) {
    wire += ` Q${(index + 0.5) * step} 24 ${(index + 1) * step} 4`;
  }
  canvas.append(svg("path", { d: wire, fill: "none", stroke: "#1f3b26", "stroke-width": 2.5 }));
  for (let index = 0; index < count; index += 1) {
    const color = BULB_COLORS[index % BULB_COLORS.length];
    const tilt = index % 2 ? 12 : -12;
    const bulb = svg("g", {
      class: "bulb",
      transform: `translate(${(index + 0.5) * step} 13) rotate(${tilt})`,
      style: `--c:${color};--d:${((index * 0.37) % 1.6).toFixed(2)}s`,
    });
    bulb.append(
      svg("path", { d: "M0 6 C-8 11 -9 22 0 30 C9 22 8 11 0 6 Z", fill: color, stroke: "#1a1a1a", "stroke-width": 1.6 }),
      svg("ellipse", { cx: -2.6, cy: 15, rx: 1.7, ry: 4.4, fill: "#fff", opacity: 0.75 }),
      svg("rect", { x: -4, y: 0, width: 8, height: 8, rx: 1.6, fill: "#2d5a27", stroke: "#1a1a1a", "stroke-width": 1.6 }),
    );
    canvas.append(bulb);
  }
  root.replaceChildren(canvas);
}

function route(moveFocus) {
  const hash = readHash();
  if (hash.startsWith("/join/")) {
    renderJoin(hash.slice("/join/".length));
    return;
  }
  if (hash.startsWith("/gift/")) {
    openGift(hash.slice("/gift/".length));
    return;
  }
  if (hash === "/preview") {
    renderReveal({ event: "Sample", giver: "You", receiver: "Rudolph" }, { sample: true });
    return;
  }
  if (hash.startsWith("/party")) {
    show("party", moveFocus);
    const party = loadJson(sessionStorage, PARTY_KEY);
    if (party?.envelopes) showPartyResults(party);
    else showPartyForm();
    return;
  }
  if (hash.startsWith("/blind")) {
    show("blind", moveFocus);
    const wizard = loadWizard();
    if (wizard?.invite) showBlindCollect(wizard);
    else setBlindStep(1);
    return;
  }
  show("home", moveFocus);
}

document.querySelector("#sound").addEventListener("click", async () => {
  const turningOn = localStorage.getItem(SOUND_KEY) !== "on";
  localStorage.setItem(SOUND_KEY, turningOn ? "on" : "off");
  renderSound();
  if (turningOn) playJingle();
});

document.addEventListener("visibilitychange", () => {
  if (document.hidden) coverReveal();
});

setupBlind();
setupParty();
renderSound();
makeSnow();
makeLights();
let lightsTimer = 0;
window.addEventListener("resize", () => {
  window.clearTimeout(lightsTimer);
  lightsTimer = window.setTimeout(makeLights, 150);
});
window.addEventListener("hashchange", () => route(true));
route(false);
