const $ = s => document.querySelector(s);
const LANGS = {
  whisper: [["auto", "Auto-detect (Hindi + English)"], ["hinglish", "Hinglish (Roman script)"], ["hi", "Hindi (Devanagari)"], ["en", "English"]],
  browser: [["hi-IN", "Hindi (India)"], ["en-IN", "English (India)"], ["en-US", "English (US)"]],
};
const S = { running: false, final: "", t0: 0, engine: "whisper", items: [] };
const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const status = m => ($("#status").textContent = m);
const fmt = d => new Date(d.endsWith("Z") ? d : d + "Z").toLocaleString();
async function api(path, opts = {}) {
  const r = await fetch("/api" + path, { headers: { "Content-Type": "application/json" }, ...opts });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail || r.statusText);
  return r.status === 204 ? null : r.json();
}

function fillLangs() { $("#lang").innerHTML = LANGS[$("#engine").value].map(([v, l]) => `<option value="${v}">${l}</option>`).join(""); }
$("#engine").onchange = fillLangs; fillLangs();

const live = (p = "") => ($("#live").innerHTML = esc(S.final) + `<span class="p"> ${esc(p)}</span>`);
const addFinal = t => { t = (t || "").trim(); if (t) S.final += (S.final ? " " : "") + t; live(); };
function ui(on) { const b = $("#rec"); b.textContent = on ? "■ Stop" : "● Start"; b.classList.toggle("rec", on); $("#engine").disabled = $("#lang").disabled = on; }

// ---- Whisper (server) engine: stream 16 kHz PCM over WebSocket ----
async function startWhisper(lang) {
  const ws = (S.ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws/transcribe`));
  ws.binaryType = "arraybuffer";
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error("WebSocket connection failed")); });
  const ready = new Promise(r => (S.ready = r));
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.type === "ready") S.ready();
    else if (m.type === "partial") live(m.text);
    else if (m.type === "final") { addFinal(m.text); live(); }
    else if (m.type === "done") S.done && S.done();
    else if (m.type === "error") status("Server error: " + m.message);
  };
  ws.send(JSON.stringify({ type: "start", language: lang }));
  status("Loading speech model (first time can take a while)…");
  await ready;
  S.stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
  S.ctx = new AudioContext();
  await S.ctx.audioWorklet.addModule("/pcm-worklet.js");
  S.node = new AudioWorkletNode(S.ctx, "pcm");
  S.node.port.onmessage = e => ws.readyState === 1 && ws.send(e.data);
  const mute = S.ctx.createGain(); mute.gain.value = 0;
  S.ctx.createMediaStreamSource(S.stream).connect(S.node); S.node.connect(mute).connect(S.ctx.destination);
}
function releaseMic() {
  S.node && S.node.disconnect(); S.stream && S.stream.getTracks().forEach(t => t.stop());
  S.ctx && S.ctx.state !== "closed" && S.ctx.close(); S.node = S.stream = S.ctx = null;
}
async function stopWhisper() {
  releaseMic();
  const done = new Promise(r => (S.done = r));
  if (S.ws.readyState === 1) S.ws.send(JSON.stringify({ type: "stop" }));
  await Promise.race([done, new Promise(r => setTimeout(r, 20000))]);
  S.ws.close(); finish();
}

// ---- Browser Web Speech API engine (fallback, Chrome/Edge) ----
function startBrowser(lang) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) throw new Error("Web Speech API not supported in this browser. Use Chrome/Edge or the Whisper engine.");
  const r = (S.rec = new SR()); r.lang = lang; r.continuous = true; r.interimResults = true;
  r.onresult = e => {
    let interim = "";
    for (let i = e.resultIndex; i < e.results.length; i++) e.results[i].isFinal ? addFinal(e.results[i][0].transcript) : (interim += e.results[i][0].transcript);
    live(interim);
  };
  r.onerror = e => e.error !== "no-speech" && status("Speech error: " + e.error);
  r.onend = () => { if (S.running) { try { r.start(); } catch {} } else finish(); };
  r.start();
}

// ---- start / stop / save ----
async function start() {
  S.engine = $("#engine").value; S.final = ""; live(); S.t0 = Date.now();
  try {
    S.engine === "whisper" ? await startWhisper($("#lang").value) : startBrowser($("#lang").value);
    S.running = true; ui(true); status("Listening… speak now");
  } catch (e) { releaseMic(); S.ws && S.ws.close(); status("Error: " + e.message); }
}
async function stop() {
  S.running = false; ui(false); status("Finishing…");
  S.engine === "whisper" ? await stopWhisper() : S.rec.stop();
}
async function finish() {
  live();
  if (!S.final.trim()) return status("No speech detected.");
  try {
    await api("/transcriptions", { method: "POST", body: JSON.stringify({
      title: "Recording " + new Date().toLocaleString(), text: S.final.trim(), engine: S.engine,
      language: $("#lang").value, duration_sec: (Date.now() - S.t0) / 1000 }) });
    status("Saved to history ✓"); load();
  } catch (e) { status("Could not save: " + e.message); }
}
$("#rec").onclick = () => (S.running ? stop() : start());

// ---- history dashboard (CRUD) ----
async function load() {
  const d = await api("/transcriptions?q=" + encodeURIComponent($("#q").value));
  S.items = d.items; $("#count").textContent = d.total;
  $("#rows").innerHTML = d.items.map(i => `<tr><td>${i.id}</td><td><b>${esc(i.title)}</b><div>${esc(i.text)}</div></td>
    <td>${esc(i.engine)} · ${esc(i.language)}</td><td>${fmt(i.created_at)}</td>
    <td><button data-a="edit" data-id="${i.id}">Edit</button> <button data-a="del" data-id="${i.id}">Delete</button></td></tr>`).join("")
    || `<tr><td colspan="5" class="muted">No transcriptions yet.</td></tr>`;
}
let editId = null;
function openDlg(item) {
  editId = item ? item.id : null;
  $("#dtitle").textContent = item ? "Edit transcription #" + item.id : "New entry";
  $("#f-title").value = item ? item.title : ""; $("#f-text").value = item ? item.text : ""; $("#dlg").showModal();
}
$("#new").onclick = () => openDlg(null);
$("#cancel").onclick = () => $("#dlg").close();
$("#save").onclick = async () => {
  const body = JSON.stringify({ title: $("#f-title").value, text: $("#f-text").value });
  try {
    await api(editId ? "/transcriptions/" + editId : "/transcriptions", { method: editId ? "PUT" : "POST", body });
    $("#dlg").close(); load();
  } catch (e) { alert(e.message); }
};
$("#rows").onclick = async e => {
  const b = e.target.closest("button"); if (!b) return;
  const id = +b.dataset.id;
  if (b.dataset.a === "edit") openDlg(S.items.find(i => i.id === id));
  if (b.dataset.a === "del" && confirm("Delete transcription #" + id + "?")) { await api("/transcriptions/" + id, { method: "DELETE" }); load(); }
};
let tm; $("#q").oninput = () => { clearTimeout(tm); tm = setTimeout(load, 250); };
load();
