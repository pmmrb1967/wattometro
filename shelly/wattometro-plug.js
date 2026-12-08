// SPDX-License-Identifier: AGPL-3.0-or-later
// Wattómetro — script for a Shelly plug (Gen3 with a metered switch, e.g. Shelly Plug M Gen3).
// Installation: shelly/README.md. API it relies on: docs/shelly.md, "Tomadas".
//
// The plug's version of shelly/wattometro.js (the panel's EM): the same queue,
// sending and clock handling, without the gap filling from the device's minute
// log (a plug keeps none). It only collects and sends (CLAUDE.md): every second
// it reads switch:0, every minute it closes the minute and queues it, and it
// sends the queue to POST /v1/ingest (payload format 1, server/src/ingest.ts).
// It sends no boot time: an outage is the panel's Shelly to tell (docs/voltage.md).
//
// Switching (plug-0.2.0, docs/shelly.md "Ligar e desligar"): every request says
// whether the relay is on ("o") and which order it last applied ("k"); the
// answer may bring an order, cmd: {id, on}, from the app (the user, or the
// automatic cut near the meter's limit). Each id is applied once, and kept in
// KVS (wattometro_cmd) across restarts, so a button pressed on the plug
// afterwards is never undone by an old order. The script decides nothing.
//
// Less to send (plug-0.3.0, docs/readings-1s.md "Tomadas e circuitos"): a
// steady minute (power within STEADY_W) goes without its seconds, with its
// apparent peak in "sx", as the server keeps it anyway; and while the plug is
// idle (every queued minute at most IDLE_W) the minutes wait and go together
// every IDLE_EVERY seconds. A minute with any load, a relay that changed or an
// order just applied is sent at once, as before.
//
// Configuration (KVS, set once; restart the script after changing it). With an
// underscore: the Plug M Gen3 on firmware 2.2.0 refuses keys with dots
// (docs/shelly.md, "Tomadas"):
//   wattometro_url      https://app.wattometro.workers.dev/v1/ingest
//   wattometro_token    the device token from Definições → Dispositivos
//   wattometro_seconds  'false' sends the minute aggregate only (a heater has
//                       nothing to recognise in its seconds); anything else sends them
// pnpm shelly:install also writes them into the copy of this script it uploads
// (INSTALLED, INSTALLED_SECONDS, empty here): used when KVS lacks them.
//
// Conservative JavaScript on purpose: the Shelly interpreter is a subset.

let SCRIPT_VERSION = 'plug-0.3.0';
let FORMAT = 1;
// Sizing as for the EM Gen3 (shelly/wattometro.js): a request needs about
// SEND_OVERHEAD + SEND_FACTOR × body bytes at its peak.
let MAX_BODY = 2200;
let SEND_OVERHEAD = 6000;
let SEND_FACTOR = 4;
let MAX_MINUTES_PER_REQUEST = 20;
let QUEUE_MAX = 240; // minutes kept while offline, if memory allows
let LOW_MEMORY = 8000;
let SEND_GAP = 5;
let MAX_BACKOFF = 300;
let INT16 = 32767;
// The plug's energy total moves every second (docs/shelly.md, "Tomadas"): the
// minute's energy is read at the first tick of the next one.
let COUNTER_SETTLE = 0;
let CLOCK_TOLERANCE = 60;
let CLOCK_JUMP = 30;
let CHANNEL = 0;
// The same tolerance as the server's (server/src/ingest.ts, STEADY_W).
let STEADY_W = 5;
// At most this many watts all minute: idle (off, or a charger on standby).
let IDLE_W = 5;
// Idle minutes wait at most this long before they are sent.
let IDLE_EVERY = 300;

let cfg = { url: null, token: null, seconds: null, cmd: null };
let applied = 0; // the id of the last order applied (0: none yet)
let applying = false;
let INSTALLED = { url: '', token: '' };
let INSTALLED_SECONDS = null;
let info = Shelly.getDeviceInfo();

let cur = null; // the minute being collected
let done = null; // the minute just closed, waiting for its energy
let base = null; // energy total (whole Wh) up to the start of `done`
let queue = []; // [{t, a: aggregate JSON, s: per-second JSON fragment or null, sent}]
let sending = false;
let sendSeq = 0;
let nextSend = 0;
let failures = 0;
let lastNow = 0;
let clockOffset = 0;
let lastRaw = null;
let sentRaw = 0;
// What the last request that got through said: the relay and the last order.
let toldRelay = null;
let toldApplied = -1;
let sentRelay = null;
let sentApplied = -1;

function clamp(value) {
  if (value > INT16) return INT16;
  if (value < -INT16) return -INT16;
  return value;
}

function emptySeries() {
  let series = [];
  for (let i = 0; i < 60; i++) series.push(null);
  return series;
}

function relayOn() {
  let s = Shelly.getComponentStatus('switch', CHANNEL);
  return s && typeof s.output === 'boolean' ? s.output : null;
}

// An order from the app: applied once per id, then remembered.
function applyOrder(cmd) {
  if (!cmd || typeof cmd.id !== 'number' || typeof cmd.on !== 'boolean') return;
  if (cmd.id === applied || applying) return;
  applying = true;
  Shelly.call('Switch.Set', { id: CHANNEL, on: cmd.on }, function (result, errorCode) {
    applying = false;
    if (errorCode !== 0) {
      print('wattometro: switch failed:', errorCode);
      return;
    }
    applied = cmd.id;
    print('wattometro: order', cmd.id, cmd.on ? 'on' : 'off');
    Shelly.call('KVS.Set', { key: 'wattometro_cmd', value: String(cmd.id) });
  });
}

function energyFloor() {
  let s = Shelly.getComponentStatus('switch', CHANNEL);
  if (!s || !s.aenergy || typeof s.aenergy.total !== 'number') return null;
  return Math.floor(s.aenergy.total);
}

function openMinute(start) {
  cur = { t: start, p: emptySeries(), q: emptySeries(), u: emptySeries(), sx: 0 };
}

function sample(second) {
  let s = Shelly.getComponentStatus('switch', CHANNEL);
  if (!s || typeof s.apower !== 'number' || typeof s.voltage !== 'number') return;
  let p = s.apower;
  cur.p[second] = clamp(Math.round(p));
  cur.u[second] = clamp(Math.round(s.voltage * 10));
  if (typeof s.current === 'number') {
    // The plug gives no apparent power: S = V × I (RMS values over the second).
    let va = s.voltage * s.current;
    cur.q[second] = clamp(Math.round(Math.sqrt(Math.max(va * va - p * p, 0))));
    if (va > cur.sx) cur.sx = va;
  }
}

// Closes `cur` into `done` (null when it has no samples).
function closeMinute() {
  let n = 0,
    sumP = 0,
    sumS = 0,
    sumU = 0;
  let pn = INT16,
    px = -INT16,
    vn = INT16,
    vx = 0;
  for (let i = 0; i < 60; i++) {
    let p = cur.p[i];
    if (p === null) continue;
    let u = cur.u[i];
    let q = cur.q[i] === null ? 0 : cur.q[i];
    n++;
    sumP += p;
    sumS += Math.sqrt(p * p + q * q);
    sumU += u;
    if (p < pn) pn = p;
    if (p > px) px = p;
    if (u < vn) vn = u;
    if (u > vx) vx = u;
  }
  done = null;
  if (n > 0) {
    let aggregate = {
      t: cur.t,
      c: CHANNEL,
      n: n,
      e: 0,
      pa: Math.round(sumP / n),
      pn: pn,
      px: px,
      va: Math.round(sumU / n),
      vn: vn,
      vx: vx,
      pf: sumS > 0 ? Math.round((100 * sumP) / sumS) : 100
    };
    let seconds = null;
    if (cfg.seconds && px - pn > STEADY_W) {
      seconds =
        ',"p":' +
        JSON.stringify(cur.p) +
        ',"q":' +
        JSON.stringify(cur.q) +
        ',"u":' +
        JSON.stringify(cur.u);
    } else {
      // The highest apparent power of the minute stands in for the seconds.
      aggregate.sx = Math.max(0, px, Math.min(INT16, Math.round(cur.sx)));
    }
    done = { a: aggregate, s: seconds, idle: px <= IDLE_W };
  }
}

// Gives `done` the energy the total gained since `base`, and queues it.
function settleMinute() {
  let counter = energyFloor();
  if (done !== null) {
    if (counter !== null && base !== null) {
      // A total that went down was reset: count what it holds now.
      done.a.e = Math.min(1000, counter >= base ? counter - base : counter);
    }
    queue.push({ t: done.a.t, a: JSON.stringify(done.a), s: done.s, idle: done.idle, sent: 0 });
    done = null;
    trimQueue();
  }
  base = counter;
}

function memoryFree() {
  if (typeof Shelly.getCurrentScriptId !== 'function') return null;
  let status = Shelly.getComponentStatus('script', Shelly.getCurrentScriptId());
  return status && typeof status.mem_free === 'number' ? status.mem_free : null;
}

function dropOldest() {
  for (let i = 0; i < queue.length - 1; i++) {
    if (queue[i].s !== null) {
      queue[i].s = null;
      return true;
    }
  }
  if (queue.length > 1) {
    queue.splice(0, 1);
    return true;
  }
  return false;
}

// Oldest per-second values go first, then the oldest minutes.
function trimQueue() {
  while (queue.length > QUEUE_MAX) queue.splice(0, 1);
  let free = memoryFree();
  while (free !== null && free < LOW_MEMORY && dropOldest()) free = memoryFree();
}

function entryJson(entry) {
  return entry.s === null ? entry.a : entry.a.slice(0, entry.a.length - 1) + entry.s + '}';
}

function backoff(seconds) {
  failures++;
  let wait = seconds > 0 ? seconds : Math.min(MAX_BACKOFF, 10 * Math.pow(2, failures - 1));
  nextSend = lastNow + wait;
}

// Idle minutes wait, unless the relay or the last order is news to the server.
function worthSending(now, relay) {
  if (relay !== toldRelay || applied !== toldApplied) return true;
  if (now - queue[0].t >= IDLE_EVERY) return true;
  for (let i = 0; i < queue.length; i++) if (!queue[i].idle) return true;
  return false;
}

function onSent(result, errorCode, errorMessage) {
  sending = false;
  let seq = sendSeq;
  if (errorCode !== 0 || !result) {
    print('wattometro: send failed:', errorCode, errorMessage);
    backoff(0);
    return;
  }
  let code = result.code;
  if (code === 401 || code === 429 || code >= 500) {
    print('wattometro: server answered', code);
    backoff(code === 429 ? 60 : 0);
    return;
  }
  if (code >= 300) print('wattometro: dropped minutes, server answered', code);
  else {
    toldRelay = sentRelay;
    toldApplied = sentApplied;
    followServerClock(result.body);
  }
  let kept = [];
  for (let i = 0; i < queue.length; i++) if (queue[i].sent !== seq) kept.push(queue[i]);
  queue = kept;
  failures = 0;
  nextSend = lastNow + SEND_GAP;
}

function followServerClock(body) {
  let answer = null;
  try {
    answer = JSON.parse(body);
  } catch (e) {
    return;
  }
  if (!answer) return;
  if (answer.rejected > 0) print('wattometro: server rejected', answer.rejected, 'minutes');
  applyOrder(answer.cmd);
  if (typeof answer.now !== 'number') return;
  let off = answer.now - sentRaw;
  let next = Math.abs(off) > CLOCK_TOLERANCE ? off : 0;
  if (next !== clockOffset) print('wattometro: clock offset', next, 's');
  clockOffset = next;
}

function maybeSend(now) {
  if (sending || now < nextSend || !cfg.url || !cfg.token || queue.length === 0) return;
  let relay = relayOn();
  if (!worthSending(now, relay)) return;
  let free = memoryFree();
  let budget = MAX_BODY;
  if (free !== null) budget = Math.min(MAX_BODY, Math.floor((free - SEND_OVERHEAD) / SEND_FACTOR));
  let head =
    '{"v":' +
    FORMAT +
    ',"sv":' +
    JSON.stringify(SCRIPT_VERSION) +
    (relay === null ? '' : ',"o":' + (relay ? 'true' : 'false')) +
    (applied > 0 ? ',"k":' + applied : '') +
    ',"m":' +
    JSON.stringify(info.model) +
    ',"fw":' +
    JSON.stringify(info.ver) +
    ',"min":[';
  let size = head.length + 2;
  let parts = [];
  for (let i = 0; i < queue.length && parts.length < MAX_MINUTES_PER_REQUEST; i++) {
    let json = entryJson(queue[i]);
    if (size + json.length + 1 > budget) break;
    parts.push(json);
    size += json.length + 1;
  }
  if (parts.length === 0) {
    if (queue[0].s !== null) queue[0].s = null;
    return;
  }
  sendSeq++;
  for (let i = 0; i < parts.length; i++) queue[i].sent = sendSeq;
  sending = true;
  sentRaw = lastRaw;
  sentRelay = relay;
  sentApplied = applied;
  Shelly.call(
    'HTTP.Request',
    {
      method: 'POST',
      url: cfg.url,
      body: head + parts.join(',') + ']}',
      headers: { Authorization: 'Bearer ' + cfg.token, 'Content-Type': 'application/json' },
      timeout: 10
    },
    onSent
  );
}

function tick() {
  let sys = Shelly.getComponentStatus('sys');
  if (!sys || typeof sys.unixtime !== 'number') return; // no time before NTP sync
  let raw = Math.floor(sys.unixtime);
  if (lastRaw !== null && Math.abs(raw - lastRaw - 1) > CLOCK_JUMP) clockOffset = 0;
  lastRaw = raw;
  let now = raw + clockOffset;
  if (now + CLOCK_JUMP < lastNow) nextSend = now;
  lastNow = now;
  let start = now - (now % 60);
  if (cur === null) {
    openMinute(start);
  } else if (start !== cur.t) {
    if (done !== null) settleMinute();
    if (start > cur.t) closeMinute();
    openMinute(start);
  }
  sample(now - start);
  // Once the total has moved: the closed minute's energy, or the first base.
  if (now - start >= COUNTER_SETTLE && (done !== null || base === null)) settleMinute();
  maybeSend(now);
}

function loadConfig(keys, done) {
  if (keys.length === 0) return done();
  let key = keys[0];
  Shelly.call('KVS.Get', { key: 'wattometro_' + key }, function (result, errorCode) {
    if (errorCode === 0 && result && result.value !== undefined) cfg[key] = result.value;
    loadConfig(keys.slice(1), done);
  });
}

loadConfig(['url', 'token', 'seconds', 'cmd'], function () {
  if (cfg.cmd !== null) applied = Math.max(0, Math.floor(Number(cfg.cmd)) || 0);
  if (!cfg.url && INSTALLED.url) cfg.url = INSTALLED.url;
  if (!cfg.token && INSTALLED.token) cfg.token = INSTALLED.token;
  if (cfg.seconds === null && INSTALLED_SECONDS !== null) cfg.seconds = INSTALLED_SECONDS;
  cfg.seconds = cfg.seconds !== false && cfg.seconds !== 'false';
  if (!cfg.url || !cfg.token) print('wattometro: set wattometro_url and wattometro_token in KVS');
  print('wattometro', SCRIPT_VERSION, 'seconds', cfg.seconds, info.model, info.ver);
  Timer.set(1000, true, tick);
});
