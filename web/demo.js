// Everything here is the real protocol code, running in the visitor's browser.
import { hexToBytes, zeroAddress } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createCode, readCode, seal, unseal } from "../src/crypto.js";
import { advance, buildEntry, checkSpace, deriveSpaceId, EMPTY_HEAD, typedData } from "../src/protocol.js";
import { redact } from "../src/redact.js";
import { drawGlyph } from "./glyphs.js";

const $ = (id) => document.getElementById(id);
const short = (h) => `${h.slice(0, 10)}…${h.slice(-6)}`;
const account = privateKeyToAccount(generatePrivateKey());
const { salt, key, controller } = await readCode(createCode(account.address));
const space = {
  id: deriveSpaceId(controller, salt),
  controller,
  authorizer: controller,
  salt,
  chainId: 84532,
  registry: zeroAddress,
};
space.signature = await account.signTypedData(typedData(space, "SpaceRegistration", { spaceId: space.id, ...space }));

const log = []; // what a relay would hold
let head = EMPTY_HEAD; // what the agent remembers
let broken = -1;
const glow = new Map();

async function carve(text) {
  const sequence = head.sequence + 1;
  const payload = await seal(
    { type: "note", text: redact({ text }).value.text, at: new Date().toISOString() },
    key,
    space.id,
    sequence,
  );
  const entry = { ...(await buildEntry({ account, space, head, payload })), payload };
  head = await advance(space, head, entry);
  log.push({ ...entry, root: head.stateRoot, label: `#${sequence}` });
  glow.set(sequence, performance.now());
}

/** What any reader does: start from nothing, trust nothing. */
async function check() {
  let h = EMPTY_HEAD;
  await checkSpace(space);
  for (const [i, e] of log.entries()) {
    try {
      h = await advance(space, h, e);
      await unseal(e.payload, key, space.id, h.sequence);
    } catch (error) {
      broken = i;
      return error.message;
    }
  }
  broken = -1;
  return h.stateRoot === head.stateRoot
    ? null
    : `The last ${head.sequence - h.sequence} entries are gone, and the agent knows it`;
}

const face = $("face");
const ROWS = 12;
const COLS = 5;
function draw(now) {
  const d = Math.min(devicePixelRatio || 1, 2);
  const w = face.clientWidth;
  const h = face.clientHeight;
  if (w && (face.width !== Math.round(w * d) || face.height !== Math.round(h * d))) {
    face.width = Math.round(w * d);
    face.height = Math.round(h * d);
  }
  const c = face.getContext("2d");
  c.setTransform(d, 0, 0, d, 0, 0);
  c.clearRect(0, 0, w, h);
  const unit = Math.min(w * 0.4, h * 0.2);
  const top = unit * 1.15;
  const half = (y) => unit * (0.72 + 0.28 * ((y - top) / (h - top)));
  c.fillStyle = "#0b0608";
  c.beginPath();
  c.moveTo(w / 2, 0);
  c.lineTo(w / 2 + half(top), top);
  c.lineTo(w / 2 + half(h), h);
  c.lineTo(w / 2 - half(h), h);
  c.lineTo(w / 2 - half(top), top);
  c.fill();
  // The side in shadow, so the stone has a volume.
  c.fillStyle = "#2a0d0a";
  c.beginPath();
  c.moveTo(w / 2, 0);
  c.lineTo(w / 2 + half(top), top);
  c.lineTo(w / 2 + half(h), h);
  c.lineTo(w / 2 + half(h) * 1.24, h);
  c.lineTo(w / 2 + half(top) * 1.24, top * 0.93);
  c.fill();
  const rh = (h - top) / (ROWS + 0.6);
  let moving = false;
  for (const [i, e] of log.slice(-ROWS).entries()) {
    const index = log.length - Math.min(log.length, ROWS) + i;
    const y = h - (i + 1.1) * rh;
    const s = Math.min(rh * 0.92, (half(y) * 2) / (COLS + 0.8));
    const age = (now - (glow.get(e.delta.sequence) ?? 0)) / 900;
    if (age < 1) moving = true;
    const bad = broken >= 0 && index >= broken;
    c.strokeStyle = bad
      ? "#6d4a44"
      : age < 1
        ? `rgb(255 ${Math.round(236 - 130 * age)} ${Math.round(214 - 160 * age)})`
        : "#ff6a36";
    const bytes = hexToBytes(e.root);
    for (let k = 0; k < COLS; k++) drawGlyph(c, bytes[k], w / 2 + (k - COLS / 2) * s, y + (rh - s) / 2, s);
    if (index === broken) {
      c.strokeStyle = "#ffe3d0";
      c.lineWidth = 2;
      c.beginPath();
      const L = w / 2 - half(y);
      for (let k = 0; k <= 9; k++) c.lineTo(L + (k / 9) * half(y) * 2, y + rh * (0.5 + 0.42 * Math.sin(k * 2.7 + index)));
      c.stroke();
    }
  }
  if (moving) requestAnimationFrame(draw);
}
const ro = new ResizeObserver(() => requestAnimationFrame(draw));
ro.observe(face);

function show(message, good) {
  $("verdict").textContent = message;
  $("verdict").dataset.state = good ? "ok" : "bad";
  $("root").textContent = short(head.stateRoot);
  $("count").textContent = String(log.length);
  $("sig").textContent = log.length ? short(log.at(-1).signature) : "none yet";
  for (const id of ["edit", "drop", "swap"]) $(id).disabled = broken >= 0 || log.length < 2 || head.sequence !== log.length;
  $("heal").hidden = !saved;
  $("carve").disabled = Boolean(saved);
  requestAnimationFrame(draw);
}
async function verify() {
  const problem = await check();
  show(
    problem ? `Caught. ${problem}.` : `Verified. ${log.length} entries, each signed by ${short(account.address)} and in order.`,
    !problem,
  );
}

let saved = null;
const cheat = (id, fn) => {
  $(id).onclick = async () => {
    saved = log.map((e) => ({ ...e }));
    fn();
    await verify();
  };
};
cheat("edit", () => {
  const i = Math.floor(log.length / 2);
  const payload = log[i].payload.slice();
  payload[40] ^= 1;
  log[i] = { ...log[i], payload };
});
cheat("drop", () => log.splice(-2, 1));
cheat("swap", () => {
  const n = log.length;
  [log[n - 1], log[n - 2]] = [log[n - 2], log[n - 1]];
});
$("heal").onclick = async () => {
  log.splice(0, log.length, ...saved);
  saved = null;
  await verify();
};
$("form").onsubmit = async (e) => {
  e.preventDefault();
  const text = $("memory").value.trim();
  if (!text || saved) return;
  $("memory").value = "";
  await carve(text);
  await verify();
};
for (const t of [
  "Chose Base: customers already hold funds there",
  "Refunds above $500 need two signatures",
  "Invoice 1042 was paid twice, refund pending",
  "Rebalanced treasury to 60% USDC",
  "Supplier asked for net 30, declined",
  "Gas above 40 gwei: wait until morning",
  "User prefers one summary a day",
])
  await carve(t);
await verify();
