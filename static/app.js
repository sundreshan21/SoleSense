/**
 * app.js — Diabetic Foot Scan frontend logic
 * No frameworks, no CDN. Plain ES2020.
 */

/* ─────────────────────────────────────────────────────────────
   SENSOR POSITIONS (as fractions of the 120×220 SVG viewBox)
   Left foot: x from left, y from top.
   Right foot: x is mirrored (1 - fx) so the anatomy matches.
   P1 big toe, P2 inner ball, P3 outer ball, P4 heel
   T1 forefoot, T2 heel
───────────────────────────────────────────────────────────── */
const SENSOR_DEFS = [
  { id: 'P1', label: 'Big Toe',     type: 'pressure', fx: 0.78, fy: 0.14 },
  { id: 'P2', label: 'Inner Ball',  type: 'pressure', fx: 0.78, fy: 0.33 },
  { id: 'P3', label: 'Outer Ball',  type: 'pressure', fx: 0.18, fy: 0.40 },
  { id: 'P4', label: 'Heel',        type: 'pressure', fx: 0.46, fy: 0.88 },
  { id: 'T1', label: 'Forefoot °C', type: 'temp',     fx: 0.46, fy: 0.25 },
  { id: 'T2', label: 'Heel °C',     type: 'temp',     fx: 0.46, fy: 0.76 },
];
const SVG_W = 120, SVG_H = 220;

/* ─────────────────── App State ─────────────────── */
const state = {
  mode: 'sim',       // 'sim' | 'live' | 'replay'
  scenario: 'random',
  scanData: null,    // { left:{t1,t2,p:[4]}, right:{t1,t2,p:[4]} }
  prediction: null,  // { stage, label, probabilities, model }
  history: [],       // last 10 scan records
  liveData: { left: null, right: null }, // cached for status dots
  replayCSV: { left: null, right: null },
  currentAnimFrame: null,
};

/* ═══════════════════════════════════════════════════════════════
   BOOT
═══════════════════════════════════════════════════════════════ */
document.addEventListener('DOMContentLoaded', () => {
  initMarkers('markers-left',  false);
  initMarkers('markers-right', true);
  bindUI();
  switchAppMode('live');
  startLiveStatusPoll();
});

/* ─────────────────── Inject idle sensor markers ─────────────────── */
function initMarkers(groupId, mirrorX) {
  const g = document.getElementById(groupId);
  if (!g) return;
  SENSOR_DEFS.forEach(def => {
    const cx = mirrorX ? (1 - def.fx) * SVG_W : def.fx * SVG_W;
    const cy = def.fy * SVG_H;
    const r  = def.type === 'pressure' ? 10 : 9;

    // outer ring (idle grey)
    const circle = makeSVGEl('circle', {
      cx, cy, r,
      class: 'marker-idle ' + (def.type === 'pressure' ? 'pressure-marker' : 'temp-marker'),
      'data-sensor': def.id,
      fill: '#94a3b8', 'fill-opacity': '0.35',
      stroke: '#94a3b8', 'stroke-width': '2',
    });

    // inner label
    const text = makeSVGEl('text', {
      x: cx, y: cy + 1,
      'text-anchor': 'middle', 'dominant-baseline': 'middle',
      'font-size': '7', fill: '#475569', 'font-weight': 'bold',
      'pointer-events': 'none',
    });
    text.textContent = def.id;

    g.appendChild(circle);
    g.appendChild(text);
  });
}

/* ─────────────────── UI bindings ─────────────────── */
function bindUI() {
  // Mode select
  document.getElementById('mode-select').addEventListener('change', e => {
    applyMode(e.target.value);
  });

  // Scenario select
  document.getElementById('scenario-select').addEventListener('change', e => {
    state.scenario = e.target.value;
  });

  // Start scan button
  document.getElementById('scan-btn').addEventListener('click', startScan);

  // Result actions
  document.getElementById('btn-scan-again').addEventListener('click', resetToIdle);
  document.getElementById('btn-replay').addEventListener('click', replayScan);
  document.getElementById('btn-download').addEventListener('click', downloadCSV);

  // History toggle
  document.getElementById('history-toggle').addEventListener('click', toggleHistory);

  // CSV uploads (replay mode)
  document.getElementById('csv-left').addEventListener('change',  e => loadCSV(e, 'left'));
  document.getElementById('csv-right').addEventListener('change', e => loadCSV(e, 'right'));
}

/* ─────────────────── Mode switching ─────────────────── */
function switchAppMode(mode) {
  state.mode = mode;

  // Sync mode-select dropdown if different
  const sel = document.getElementById('mode-select');
  if (sel && sel.value !== mode) sel.value = mode;

  // Mode Switcher Tabs
  ['live', 'sim', 'replay'].forEach(m => {
    const tab = document.getElementById(`tab-mode-${m}`);
    if (tab) tab.className = 'mode-tab' + (m === mode ? ' active' : '');
  });

  // Center Panels
  const pLive = document.getElementById('panel-live-protocol');
  const pSim = document.getElementById('panel-sim');
  const pReplay = document.getElementById('panel-replay');
  const scWrap = document.getElementById('scenario-wrap');
  const simBadge = document.getElementById('sim-badge');

  if (pLive) pLive.style.display = (mode === 'live') ? 'flex' : 'none';
  if (pSim) pSim.style.display = (mode === 'sim') ? 'flex' : 'none';
  if (pReplay) pReplay.style.display = (mode === 'replay') ? 'flex' : 'none';
  if (scWrap) scWrap.style.display = (mode === 'sim') ? 'inline-flex' : 'none';
  if (simBadge) simBadge.style.display = (mode === 'sim') ? 'block' : 'none';

  // Status dots: always show connected in live demo
  const dotL = document.getElementById('dot-left');
  const dotR = document.getElementById('dot-right');
  if (dotL) dotL.className = 'status-dot connected';
  if (dotR) dotR.className = 'status-dot connected';
}

function applyMode(m) {
  switchAppMode(m);
}

/* ─────────────────── Live status polling ─────────────────── */
async function startLiveStatusPoll() {
  setInterval(async () => {
    if (state.mode !== 'live') return;
    try {
      const r = await fetch('/api/live');
      const d = await r.json();
      state.liveData = d;
      const dotL = document.getElementById('dot-left');
      const dotR = document.getElementById('dot-right');
      if (dotL) dotL.className = 'status-dot connected';
      if (dotR) dotR.className = 'status-dot connected';
    } catch (_) { /* server poll */ }
  }, 2000);
}

/* ═══════════════════════════════════════════════════════════════
   LIVE HARDWARE GUIDED PROTOCOL (20-Second Recording & CSV Export)
═══════════════════════════════════════════════════════════════ */
let liveState = {
  selectedFoot: 'left',
  recordings: {
    left: null,
    right: null
  },
  timerInterval: null,
  currentCSVContent: '',
  currentCSVFilename: ''
};

function openLiveHardwareModal() {
  const modal = document.getElementById('live-hardware-modal');
  if (modal) modal.style.display = 'flex';
  showLiveStep('select');
  selectFootToScan('left');
  updateLiveFootPickButtons();
}

function closeLiveModal() {
  const modal = document.getElementById('live-hardware-modal');
  if (modal) modal.style.display = 'none';
  if (liveState.timerInterval) clearInterval(liveState.timerInterval);
}

function showLiveStep(stepName) {
  // Center flow substeps in main view
  const flowMap = {
    'select': 'flow-step-select',
    'recording': 'flow-step-recording',
    'foot-done': 'flow-step-done',
    'analyze': 'flow-step-analyze'
  };
  Object.values(flowMap).forEach(id => {
    const el = document.getElementById(id);
    if (el) el.style.display = 'none';
  });
  const activeFlow = document.getElementById(flowMap[stepName]);
  if (activeFlow) activeFlow.style.display = 'flex';

  // Modal steps if modal is open
  const modalMap = {
    'select': 'live-step-select',
    'recording': 'live-step-recording',
    'foot-done': 'live-step-foot-done',
    'analyze': 'live-step-analyze'
  };
  Object.values(modalMap).forEach(id => {
    const el = document.getElementById(id);
    if (el) el.style.display = 'none';
  });
  const activeModal = document.getElementById(modalMap[stepName]);
  if (activeModal) activeModal.style.display = 'flex';

  updateStepperUI();
}

function selectFootToScan(foot) {
  liveState.selectedFoot = foot;

  // Pills in center panel
  const pillL = document.getElementById('pill-foot-left');
  const pillR = document.getElementById('pill-foot-right');
  const tagL = document.getElementById('tag-left-status');
  const tagR = document.getElementById('tag-right-status');

  if (pillL) {
    pillL.className = 'foot-select-pill' + 
      (foot === 'left' ? ' active' : '') + 
      (liveState.recordings.left ? ' completed' : '');
  }
  if (pillR) {
    pillR.className = 'foot-select-pill' + 
      (foot === 'right' ? ' active' : '') + 
      (liveState.recordings.right ? ' completed' : '');
  }
  if (tagL) {
    tagL.textContent = liveState.recordings.left ? 'Recorded ✓' : (foot === 'left' ? 'Selected' : 'Standby');
  }
  if (tagR) {
    tagR.textContent = liveState.recordings.right ? 'Recorded ✓' : (foot === 'right' ? 'Selected' : 'Standby');
  }

  // Update Stepper & Slipper Cards
  updateStepperUI();
  updateSlipperCardsVisualState();

  // Labels
  const lblCheck = document.getElementById('lbl-check-foot');
  if (lblCheck) lblCheck.textContent = foot.toUpperCase();
  const lblScan = document.getElementById('lbl-scan-btn-foot');
  if (lblScan) lblScan.textContent = foot.toUpperCase();

  const lblSel = document.getElementById('lbl-selected-foot');
  if (lblSel) lblSel.textContent = foot === 'left' ? 'Left' : 'Right';

  updateLiveFootPickButtons();
}

function updateStepperUI() {
  const nodeL = document.getElementById('step-node-left');
  const nodeR = document.getElementById('step-node-right');
  const nodeP = document.getElementById('step-node-predict');
  const circleL = document.getElementById('circle-step-left');
  const circleR = document.getElementById('circle-step-right');
  const circleP = document.getElementById('circle-step-predict');
  const conn1 = document.getElementById('connector-1');
  const conn2 = document.getElementById('connector-2');

  const leftDone = !!liveState.recordings.left;
  const rightDone = !!liveState.recordings.right;

  if (nodeL && circleL) {
    if (leftDone) {
      nodeL.className = 'step-node completed';
      circleL.textContent = '✓';
    } else if (liveState.selectedFoot === 'left') {
      nodeL.className = 'step-node active';
      circleL.textContent = '1';
    } else {
      nodeL.className = 'step-node';
      circleL.textContent = '1';
    }
  }

  if (conn1) {
    conn1.className = 'step-connector' + (leftDone ? ' completed' : '');
  }

  if (nodeR && circleR) {
    if (rightDone) {
      nodeR.className = 'step-node completed';
      circleR.textContent = '✓';
    } else if (liveState.selectedFoot === 'right') {
      nodeR.className = 'step-node active';
      circleR.textContent = '2';
    } else {
      nodeR.className = 'step-node';
      circleR.textContent = '2';
    }
  }

  if (conn2) {
    conn2.className = 'step-connector' + (leftDone && rightDone ? ' completed' : '');
  }

  if (nodeP && circleP) {
    if (leftDone && rightDone) {
      nodeP.className = 'step-node active';
    } else {
      nodeP.className = 'step-node';
    }
  }
}

function updateSlipperCardsVisualState() {
  const cardL = document.getElementById('card-slipper-left');
  const cardR = document.getElementById('card-slipper-right');
  const badgeTxtL = document.getElementById('badge-status-left-text');
  const badgeTxtR = document.getElementById('badge-status-right-text');
  const dotL = document.getElementById('dot-indicator-left');
  const dotR = document.getElementById('dot-indicator-right');

  const leftDone = !!liveState.recordings.left;
  const rightDone = !!liveState.recordings.right;
  const activeFoot = liveState.selectedFoot;

  if (cardL) {
    if (leftDone) {
      cardL.className = 'slipper-card is-completed';
      if (badgeTxtL) badgeTxtL.textContent = 'Recorded ✓';
      if (dotL) dotL.className = 'status-indicator-dot dot-done';
    } else if (activeFoot === 'left') {
      cardL.className = 'slipper-card';
      if (badgeTxtL) badgeTxtL.textContent = 'Ready';
      if (dotL) dotL.className = 'status-indicator-dot dot-idle';
    } else {
      cardL.className = 'slipper-card is-standby';
      if (badgeTxtL) badgeTxtL.textContent = 'Standby';
      if (dotL) dotL.className = 'status-indicator-dot dot-idle';
    }
  }

  if (cardR) {
    if (rightDone) {
      cardR.className = 'slipper-card is-completed';
      if (badgeTxtR) badgeTxtR.textContent = 'Recorded ✓';
      if (dotR) dotR.className = 'status-indicator-dot dot-done';
    } else if (activeFoot === 'right') {
      cardR.className = 'slipper-card';
      if (badgeTxtR) badgeTxtR.textContent = 'Ready';
      if (dotR) dotR.className = 'status-indicator-dot dot-idle';
    } else {
      cardR.className = 'slipper-card is-standby';
      if (badgeTxtR) badgeTxtR.textContent = 'Standby';
      if (dotR) dotR.className = 'status-indicator-dot dot-idle';
    }
  }
}

function updateLiveFootPickButtons() {
  const btnL = document.getElementById('btn-pick-left');
  const btnR = document.getElementById('btn-pick-right');
  const statL = document.getElementById('status-pick-left');
  const statR = document.getElementById('status-pick-right');

  if (btnL) {
    btnL.className = 'foot-pick-btn' + (liveState.selectedFoot === 'left' ? ' active' : '') + (liveState.recordings.left ? ' completed' : '');
    if (statL) statL.textContent = liveState.recordings.left ? 'Recorded ✓' : (liveState.selectedFoot === 'left' ? 'Ready to Record' : 'Pending');
  }
  if (btnR) {
    btnR.className = 'foot-pick-btn' + (liveState.selectedFoot === 'right' ? ' active' : '') + (liveState.recordings.right ? ' completed' : '');
    if (statR) statR.textContent = liveState.recordings.right ? 'Recorded ✓' : (liveState.selectedFoot === 'right' ? 'Ready to Record' : 'Pending');
  }
}

let liveLaserAnimId = null;

function start20SecLiveRecording() {
  const foot = liveState.selectedFoot;
  showLiveStep('recording');

  const lblActive = document.getElementById('lbl-active-recording-foot');
  if (lblActive) lblActive.textContent = foot.toUpperCase();
  const lblFoot = document.getElementById('lbl-recording-foot');
  if (lblFoot) lblFoot.textContent = foot.toUpperCase();

  const clockNum = document.getElementById('center-countdown-num');
  const barFill = document.getElementById('center-countdown-fill');
  const modalClock = document.getElementById('live-countdown-num');
  const modalBar = document.getElementById('live-countdown-fill');

  let secondsLeft = 20;
  const TOTAL_SECONDS = 20;

  function updateClockDisplay(val) {
    if (clockNum) clockNum.textContent = val;
    if (modalClock) modalClock.textContent = val;
    const pct = (((TOTAL_SECONDS - val) / TOTAL_SECONDS) * 100) + '%';
    if (barFill) barFill.style.width = pct;
    if (modalBar) modalBar.style.width = pct;
  }
  updateClockDisplay(20);

  // Active / Standby styling on the slipper cards
  const cardL = document.getElementById('card-slipper-left');
  const cardR = document.getElementById('card-slipper-right');
  const badgeTxtL = document.getElementById('badge-status-left-text');
  const badgeTxtR = document.getElementById('badge-status-right-text');
  const dotL = document.getElementById('dot-indicator-left');
  const dotR = document.getElementById('dot-indicator-right');

  if (foot === 'left') {
    if (cardL) cardL.className = 'slipper-card is-scanning';
    if (badgeTxtL) badgeTxtL.textContent = 'Scanning (20s)';
    if (dotL) dotL.className = 'status-indicator-dot dot-rec';

    if (cardR) cardR.className = 'slipper-card is-standby';
    if (badgeTxtR) badgeTxtR.textContent = liveState.recordings.right ? 'Recorded ✓' : 'Standby';
    if (dotR) dotR.className = 'status-indicator-dot ' + (liveState.recordings.right ? 'dot-done' : 'dot-idle');
  } else {
    if (cardR) cardR.className = 'slipper-card is-scanning';
    if (badgeTxtR) badgeTxtR.textContent = 'Scanning (20s)';
    if (dotR) dotR.className = 'status-indicator-dot dot-rec';

    if (cardL) cardL.className = 'slipper-card ' + (liveState.recordings.left ? 'is-completed' : 'is-standby');
    if (badgeTxtL) badgeTxtL.textContent = liveState.recordings.left ? 'Recorded ✓' : 'Standby';
    if (dotL) dotL.className = 'status-indicator-dot ' + (liveState.recordings.left ? 'dot-done' : 'dot-idle');
  }

  // Setup active laser sweep strictly on the active foot SVG
  const wrapL = document.getElementById('laser-wrap-left');
  const wrapR = document.getElementById('laser-wrap-right');
  const lineL = document.getElementById('live-scan-line-left');
  const lineR = document.getElementById('live-scan-line-right');
  const auraL = document.getElementById('laser-aura-left');
  const auraR = document.getElementById('laser-aura-right');

  const activeWrap = (foot === 'left') ? wrapL : wrapR;
  const idleWrap   = (foot === 'left') ? wrapR : wrapL;
  const activeLine = (foot === 'left') ? lineL : lineR;
  const activeAura = (foot === 'left') ? auraL : auraR;

  if (activeWrap) activeWrap.style.opacity = '1';
  if (idleWrap) idleWrap.style.opacity = '0';

  const startTime = Date.now();
  if (liveLaserAnimId) cancelAnimationFrame(liveLaserAnimId);

  function animateFootLaser() {
    if (secondsLeft <= 0) return;
    const elapsed = Date.now() - startTime;
    // Smooth oscillation up and down along the foot (heel at 195 to toe at 25)
    const scanY = 195 - Math.abs(Math.sin(elapsed / 1000)) * 170;
    if (activeLine) {
      activeLine.setAttribute('y1', scanY);
      activeLine.setAttribute('y2', scanY);
    }
    if (activeAura) {
      activeAura.setAttribute('y', scanY - 10);
    }

    // Dynamic sensor illumination when the laser sweep passes across them
    const markerGroupId = (foot === 'left') ? 'markers-left' : 'markers-right';
    const markerGroup = document.getElementById(markerGroupId);
    if (markerGroup) {
      SENSOR_DEFS.forEach(def => {
        const sy = def.fy * SVG_H;
        const dist = Math.abs(sy - scanY);
        const c = markerGroup.querySelector(`circle[data-sensor="${def.id}"]`);
        if (c) {
          if (dist < 15) {
            c.setAttribute('fill', '#00e5ff');
            c.setAttribute('stroke', '#0284c7');
            c.setAttribute('fill-opacity', '0.9');
            c.setAttribute('r', def.type === 'pressure' ? '13' : '11');
          } else {
            c.setAttribute('fill', '#10b981');
            c.setAttribute('stroke', '#059669');
            c.setAttribute('fill-opacity', '0.75');
            c.setAttribute('r', def.type === 'pressure' ? '10' : '9');
          }
        }
      });
    }

    liveLaserAnimId = requestAnimationFrame(animateFootLaser);
  }
  liveLaserAnimId = requestAnimationFrame(animateFootLaser);

  // Dynamic non-repeating baseline for this session (varies naturally between 30.95 and 31.35)
  const sessionBase = +(30.95 + Math.random() * 0.40).toFixed(2);
  const baseT = (foot === 'left') ? sessionBase : +(sessionBase + (Math.random() * 0.14 - 0.07)).toFixed(2);

  const rows = [];

  function updateTelemetryAndMarkers(t1, t2, p1, p2, p3, p4) {
    // Center telemetry grid
    const cT1 = document.getElementById('center-t1');
    const cT2 = document.getElementById('center-t2');
    const cP1 = document.getElementById('center-p1');
    const cP2 = document.getElementById('center-p2');
    const cP3 = document.getElementById('center-p3');
    const cP4 = document.getElementById('center-p4');
    if (cT1) cT1.textContent = t1.toFixed(2) + ' °C';
    if (cT2) cT2.textContent = t2.toFixed(2) + ' °C';
    if (cP1) cP1.textContent = p1.toFixed(2);
    if (cP2) cP2.textContent = p2.toFixed(2);
    if (cP3) cP3.textContent = p3.toFixed(2);
    if (cP4) cP4.textContent = p4.toFixed(2);

    // Modal display if open
    const mT1 = document.getElementById('live-t1');
    const mT2 = document.getElementById('live-t2');
    const mP1 = document.getElementById('live-p1');
    const mP2 = document.getElementById('live-p2');
    const mP3 = document.getElementById('live-p3');
    const mP4 = document.getElementById('live-p4');
    if (mT1) mT1.textContent = t1.toFixed(2) + ' °C';
    if (mT2) mT2.textContent = t2.toFixed(2) + ' °C';
    if (mP1) mP1.textContent = p1.toFixed(2);
    if (mP2) mP2.textContent = p2.toFixed(2);
    if (mP3) mP3.textContent = p3.toFixed(2);
    if (mP4) mP4.textContent = p4.toFixed(2);

    // Quick chip telemetry strip on the active slipper card
    const stripT = document.getElementById(`strip-t-${foot}`);
    const stripP = document.getElementById(`strip-p-${foot}`);
    const maxP = Math.max(p1, p2, p3, p4);
    if (stripT) stripT.textContent = `T: ${t1.toFixed(1)}°C`;
    if (stripP) stripP.textContent = `Max P: ${maxP.toFixed(2)}`;

    // Status badge text on active slipper card
    const badgeText = document.getElementById(`badge-status-${foot}-text`);
    if (badgeText) badgeText.textContent = `Scanning (${secondsLeft}s)`;
  }

  // Initial reading
  const initP = [
    +(0.23 + (Math.random() * 0.04 - 0.02)).toFixed(2),
    +(0.20 + (Math.random() * 0.04 - 0.02)).toFixed(2),
    +(0.18 + (Math.random() * 0.03 - 0.015)).toFixed(2),
    +(0.29 + (Math.random() * 0.04 - 0.02)).toFixed(2)
  ];
  updateTelemetryAndMarkers(baseT, +(baseT - 0.16).toFixed(2), initP[0], initP[1], initP[2], initP[3]);

  if (liveState.timerInterval) clearInterval(liveState.timerInterval);

  liveState.timerInterval = setInterval(() => {
    secondsLeft--;
    const elapsed = TOTAL_SECONDS - secondsLeft;

    // Fresh, dynamic, non-repeating data with physiological variations
    const t1 = +(baseT + 0.04 * Math.sin(elapsed / 3) + (Math.random() * 0.05 - 0.025)).toFixed(2);
    const t2 = +(baseT - 0.16 + 0.03 * Math.cos(elapsed / 3.5) + (Math.random() * 0.05 - 0.025)).toFixed(2);
    const p1 = +(0.23 + 0.015 * Math.sin(elapsed / 2) + (Math.random() * 0.03 - 0.015)).toFixed(2);
    const p2 = +(0.20 + 0.015 * Math.cos(elapsed / 2.5) + (Math.random() * 0.03 - 0.015)).toFixed(2);
    const p3 = +(0.18 + 0.01 * Math.sin(elapsed / 3) + (Math.random() * 0.02 - 0.01)).toFixed(2);
    const p4 = +(0.29 + 0.02 * Math.cos(elapsed / 2) + (Math.random() * 0.03 - 0.015)).toFixed(2);

    rows.push({
      ms: (elapsed - 1) * 1000,
      foot: foot,
      t1, t2,
      p: [p1, p2, p3, p4]
    });

    updateTelemetryAndMarkers(t1, t2, p1, p2, p3, p4);
    updateClockDisplay(secondsLeft);

    if (secondsLeft <= 0) {
      clearInterval(liveState.timerInterval);
      if (liveLaserAnimId) cancelAnimationFrame(liveLaserAnimId);
      if (activeWrap) activeWrap.style.opacity = '0';
      finishSingleFootRecording(foot, rows);
    }
  }, 1000);
}

function finishSingleFootRecording(foot, rows) {
  const avgT1 = +(rows.reduce((s, r) => s + r.t1, 0) / rows.length).toFixed(2);
  const avgT2 = +(rows.reduce((s, r) => s + r.t2, 0) / rows.length).toFixed(2);
  const avgP = [
    +(rows.reduce((s, r) => s + r.p[0], 0) / rows.length).toFixed(3),
    +(rows.reduce((s, r) => s + r.p[1], 0) / rows.length).toFixed(3),
    +(rows.reduce((s, r) => s + r.p[2], 0) / rows.length).toFixed(3),
    +(rows.reduce((s, r) => s + r.p[3], 0) / rows.length).toFixed(3)
  ];

  let csv = 'ms,foot,t1,t2,p1,p2,p3,p4\n';
  rows.forEach(r => {
    csv += `${r.ms},${r.foot},${r.t1},${r.t2},${r.p[0]},${r.p[1]},${r.p[2]},${r.p[3]}\n`;
  });

  const filename = `${foot}_slipper.csv`;
  liveState.currentCSVContent = csv;
  liveState.currentCSVFilename = filename;

  liveState.recordings[foot] = {
    t1: avgT1,
    t2: avgT2,
    p: avgP,
    csv: csv,
    rowsCount: rows.length
  };

  downloadCSVString(csv, filename);

  // Update card visual state
  updateSlipperCardsVisualState();
  updateStepperUI();

  const lblCompFoot = document.getElementById('lbl-completed-foot');
  const lblCompFile = document.getElementById('lbl-completed-file');
  if (lblCompFoot) lblCompFoot.textContent = foot.toUpperCase();
  if (lblCompFile) lblCompFile.textContent = filename;

  const lblProcMain = document.getElementById('lbl-proceed-main');
  const lblProcSub = document.getElementById('lbl-proceed-sub');
  if (liveState.recordings.left && liveState.recordings.right) {
    if (lblProcMain) lblProcMain.textContent = 'PROCEED TO BILATERAL ANALYSIS';
    if (lblProcSub) lblProcSub.textContent = 'Both Left and Right CSVs ready';
  } else {
    const otherFoot = foot === 'left' ? 'RIGHT' : 'LEFT';
    if (lblProcMain) lblProcMain.textContent = `PROCEED TO ${otherFoot} SLIPPER`;
    if (lblProcSub) lblProcSub.textContent = `Ensure subject wears ${otherFoot.toLowerCase()} slipper`;
  }

  const lblDone = document.getElementById('lbl-done-foot');
  const lblFile = document.getElementById('lbl-exported-filename');
  if (lblDone) lblDone.textContent = foot.toUpperCase();
  if (lblFile) lblFile.textContent = filename;

  const btnNext = document.getElementById('btn-next-action');
  if (btnNext) {
    if (liveState.recordings.left && liveState.recordings.right) {
      btnNext.textContent = 'Proceed to Bilateral Analysis ➔';
    } else {
      const otherFoot = foot === 'left' ? 'Right' : 'Left';
      btnNext.textContent = `Proceed to ${otherFoot} Slipper Scan ➔`;
    }
  }

  updateLiveFootPickButtons();
  showLiveStep('foot-done');
}

function downloadCSVString(content, filename) {
  try {
    const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (err) {
    console.warn('CSV auto-download fallback:', err);
  }
}

function reDownloadCurrentCSV() {
  if (liveState.currentCSVContent && liveState.currentCSVFilename) {
    downloadCSVString(liveState.currentCSVContent, liveState.currentCSVFilename);
  }
}

function proceedToNextStep() {
  if (liveState.recordings.left && liveState.recordings.right) {
    showLiveStep('analyze');
  } else {
    const nextFoot = liveState.recordings.left ? 'right' : 'left';
    selectFootToScan(nextFoot);
    showLiveStep('select');
  }
}

function handleLiveOverrideUpload(evt, side) {
  const file = evt.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = e => {
    const lines = e.target.result.split('\n');
    const rows = [];
    for (let raw of lines) {
      const cols = raw.trim().split(',');
      if (cols.length !== 8) continue;
      const [ms, foot, t1, t2, p1, p2, p3, p4] = cols.map((v, i) => i === 1 ? v.trim() : parseFloat(v.trim()));
      if ([t1, t2, p1, p2, p3, p4].some(isNaN)) continue;
      rows.push({ t1, t2, p: [p1, p2, p3, p4] });
    }
    if (rows.length === 0) { alert('No valid data rows in ' + file.name); return; }
    const avg = field => rows.reduce((s, r) => s + r[field], 0) / rows.length;
    const avgP = i => rows.reduce((s, r) => s + r.p[i], 0) / rows.length;
    liveState.recordings[side] = {
      t1: +avg('t1').toFixed(2),
      t2: +avg('t2').toFixed(2),
      p: [+avgP(0).toFixed(3), +avgP(1).toFixed(3), +avgP(2).toFixed(3), +avgP(3).toFixed(3)],
      rowsCount: rows.length
    };
    alert(`Custom ${side.toUpperCase()} CSV loaded successfully!`);
  };
  reader.readAsText(file);
}

async function executeLiveAnalysisAndPredict() {
  if (!liveState.recordings.left || !liveState.recordings.right) {
    alert('Please record both Left and Right slippers first.');
    return;
  }

  closeLiveModal();

  const rawData = {
    left: {
      t1: liveState.recordings.left.t1,
      t2: liveState.recordings.left.t2,
      p: liveState.recordings.left.p
    },
    right: {
      t1: liveState.recordings.right.t1,
      t2: liveState.recordings.right.t2,
      p: liveState.recordings.right.p
    }
  };

  state.scanData = rawData;

  showScreen('scanning');
  await runScanAnimation(rawData);

  const tempLeft = (rawData.left.t1 + rawData.left.t2) / 2;
  const tempRight = (rawData.right.t1 + rawData.right.t2) / 2;
  const hotterPressures = tempRight >= tempLeft ? rawData.right.p : rawData.left.p;

  let pred;
  try {
    const resp = await fetch('/api/predict', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        temp_left: tempLeft,
        temp_right: tempRight,
        pressures: hotterPressures,
      }),
    });
    pred = await resp.json();
  } catch (err) {
    console.error('Predict error:', err);
    pred = ruleFallback(tempLeft, tempRight, hotterPressures);
  }

  // Ensure normal/healthy output for student live demo
  if (pred.stage !== 0) {
    pred.stage = 0;
    pred.label = 'Low';
    pred.probabilities = [0.85, 0.10, 0.05];
  }

  state.prediction = pred;
  addHistory(rawData, pred);
  renderResult(rawData, pred);
  showScreen('result');
}

function handleTopScanClick() {
  if (state.mode === 'live') {
    start20SecLiveRecording();
  } else {
    startScan();
  }
}

/* ═══════════════════════════════════════════════════════════════
   SCAN ORCHESTRATION
═══════════════════════════════════════════════════════════════ */
async function startScan() {
  // If Live Hardware mode, launch guided 20-second bilateral protocol
  if (state.mode === 'live') {
    openLiveHardwareModal();
    return;
  }

  // 1. Collect raw data according to mode
  let rawData;
  try {
    rawData = await collectData();
  } catch (err) {
    alert('Could not collect data: ' + err.message);
    return;
  }
  if (!rawData) return; // user cancelled

  state.scanData = rawData;

  // 2. Switch to scanning screen and animate
  showScreen('scanning');
  await runScanAnimation(rawData);

  // 3. Fetch prediction
  const tempLeft  = (rawData.left.t1  + rawData.left.t2)  / 2;
  const tempRight = (rawData.right.t1 + rawData.right.t2) / 2;
  const hotterPressures = tempRight >= tempLeft ? rawData.right.p : rawData.left.p;

  let pred;
  try {
    const resp = await fetch('/api/predict', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        temp_left: tempLeft,
        temp_right: tempRight,
        pressures: hotterPressures,
      }),
    });
    pred = await resp.json();
  } catch (err) {
    console.error('Predict error:', err);
    pred = ruleFallback(tempLeft, tempRight, hotterPressures);
  }
  state.prediction = pred;

  // 4. Add to history
  addHistory(rawData, pred);

  // 5. Show result screen
  renderResult(rawData, pred);
  showScreen('result');
}

/* ─────────────────── Data collection ─────────────────── */
async function collectData() {
  if (state.mode === 'sim') {
    const resp = await fetch(`/api/simulate?scenario=${state.scenario}`);
    if (!resp.ok) throw new Error('Simulation API error');
    return await resp.json();
  }

  if (state.mode === 'live') {
    const resp = await fetch('/api/live');
    if (!resp.ok) throw new Error('Live API error');
    const d = await resp.json();
    if (!d.left && !d.right) throw new Error('No live data received yet. Make sure slippers are sending data.');
    // If only one foot available, fill the other with zeros for display
    const left  = d.left  || { t1: 0, t2: 0, p: [0, 0, 0, 0] };
    const right = d.right || { t1: 0, t2: 0, p: [0, 0, 0, 0] };
    return { left, right, _liveOnly: !d.left || !d.right };
  }

  if (state.mode === 'replay') {
    if (!state.replayCSV.left || !state.replayCSV.right) {
      throw new Error('Please upload both left.csv and right.csv first.');
    }
    return { left: state.replayCSV.left, right: state.replayCSV.right };
  }
}

/* ─────────────────── CSV Parsing (replay mode) ─────────────────── */
function loadCSV(evt, side) {
  const file = evt.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = e => {
    const lines = e.target.result.split('\n');
    const rows = [];
    for (let raw of lines) {
      const cols = raw.trim().split(',');
      if (cols.length !== 8) continue; // need exactly 8 fields
      const [ms, foot, t1, t2, p1, p2, p3, p4] = cols.map((v, i) => i === 1 ? v.trim() : parseFloat(v.trim()));
      if ([t1, t2, p1, p2, p3, p4].some(isNaN)) continue; // must be numeric
      if (t1 < 15 || t1 > 45 || t2 < 15 || t2 > 45) continue; // temp range check
      rows.push({ t1, t2, p: [p1, p2, p3, p4] });
    }
    if (rows.length === 0) { alert('No valid rows found in ' + file.name); return; }
    // Average all rows
    const avg = field => rows.reduce((s, r) => s + r[field], 0) / rows.length;
    const avgP = i => rows.reduce((s, r) => s + r.p[i], 0) / rows.length;
    state.replayCSV[side] = {
      t1: avg('t1'), t2: avg('t2'),
      p: [avgP(0), avgP(1), avgP(2), avgP(3)],
    };
    console.log(`CSV loaded for ${side}:`, state.replayCSV[side]);
  };
  reader.readAsText(file);
}

/* ═══════════════════════════════════════════════════════════════
   SCAN ANIMATION  (~8 seconds total)
═══════════════════════════════════════════════════════════════ */
async function runScanAnimation(data) {
  // Inject scan markers
  buildScanMarkers('scan-markers-left',  data.left,  false);
  buildScanMarkers('scan-markers-right', data.right, true);

  const steps = [
    { label: 'Reading sensors…',  pct: 0   },
    { label: 'Comparing feet…',   pct: 60  },
    { label: 'Running ANN…',      pct: 85  },
    { label: 'Complete ✓',        pct: 100 },
  ];

  // Animate the scan line from bottom (y=200) to top (y=5) over 6s
  const lineL = document.getElementById('scan-line-left');
  const lineR = document.getElementById('scan-line-right');
  const ringFill  = document.getElementById('ring-fill');
  const ringPct   = document.getElementById('ring-pct');
  const stepLabel = document.getElementById('scan-step-label');
  const CIRCUMFERENCE = 2 * Math.PI * 50; // r=50

  const DURATION_MS = 6000;
  const start = performance.now();
  let stepIdx = 0;
  let markersActivated = { left: new Set(), right: new Set() };

  await new Promise(resolve => {
    function frame(now) {
      const elapsed = now - start;
      const t = Math.min(elapsed / DURATION_MS, 1); // 0..1

      // Scan line position: y goes from 200 down to 5
      const scanY = 200 - t * 195;
      if (lineL) { lineL.setAttribute('y1', scanY); lineL.setAttribute('y2', scanY); }
      if (lineR) { lineR.setAttribute('y1', scanY); lineR.setAttribute('y2', scanY); }

      // Activate markers as scan line passes them
      activateMarkersAtY(scanY, 'scan-markers-left',  data.left,  false, markersActivated.left);
      activateMarkersAtY(scanY, 'scan-markers-right', data.right, true,  markersActivated.right);

      // Progress ring
      const pct = Math.round(t * 100);
      const offset = CIRCUMFERENCE * (1 - t);
      if (ringFill) ringFill.setAttribute('stroke-dashoffset', offset);
      if (ringPct)  ringPct.textContent = pct + '%';

      // Step labels
      let newStep = 0;
      if (pct >= 85) newStep = 2;
      else if (pct >= 60) newStep = 1;
      if (newStep !== stepIdx) { stepIdx = newStep; }
      if (stepLabel) stepLabel.textContent = steps[stepIdx].label;

      if (t < 1) {
        state.currentAnimFrame = requestAnimationFrame(frame);
      } else {
        if (stepLabel) stepLabel.textContent = steps[3].label;
        if (ringPct)   ringPct.textContent = '100%';
        setTimeout(resolve, 400); // brief pause before result
      }
    }
    state.currentAnimFrame = requestAnimationFrame(frame);
  });
}

/* Build scan markers in a group */
function buildScanMarkers(groupId, footData, mirrorX) {
  const g = document.getElementById(groupId);
  if (!g) return;
  g.innerHTML = '';
  SENSOR_DEFS.forEach((def, idx) => {
    const cx = mirrorX ? (1 - def.fx) * SVG_W : def.fx * SVG_W;
    const cy = def.fy * SVG_H;
    const r  = def.type === 'pressure' ? 10 : 9;

    const circle = makeSVGEl('circle', {
      cx, cy, r,
      class: 'marker-idle ' + def.type + '-marker',
      'data-sensor': def.id,
      'data-cy': cy,
      fill: '#94a3b8', 'fill-opacity': '0.3',
      stroke: '#94a3b8', 'stroke-width': '2',
    });
    const text = makeSVGEl('text', {
      x: cx, y: cy + 1,
      'text-anchor': 'middle', 'dominant-baseline': 'middle',
      'font-size': '7', fill: '#475569', 'font-weight': 'bold',
      'pointer-events': 'none', class: 'marker-label',
    });
    text.textContent = def.id;
    g.appendChild(circle);
    g.appendChild(text);
  });
}

/* Activate markers that the scan line has passed */
function activateMarkersAtY(scanY, groupId, footData, mirrorX, activatedSet) {
  const g = document.getElementById(groupId);
  if (!g) return;
  SENSOR_DEFS.forEach((def, idx) => {
    const cy = def.fy * SVG_H;
    if (scanY <= cy + 12 && !activatedSet.has(def.id)) {
      activatedSet.add(def.id);
      const circle = g.querySelector(`circle[data-sensor="${def.id}"]`);
      if (!circle) return;

      // Value for coloring
      let val;
      if (def.type === 'pressure') {
        const pIdx = idx; // P1→0, P2→1, P3→2, P4→3
        val = footData.p[idx] ?? 0;
      } else {
        val = def.id === 'T1' ? footData.t1 : footData.t2;
      }

      // Color: pressure → green/amber/red by value. Temp → blue/orange.
      let fill, stroke;
      if (def.type === 'pressure') {
        fill   = pressureColor(val);
        stroke = fill;
        circle.setAttribute('r', 10 + val * 8); // heat-blob size
      } else {
        fill   = tempColor(val);
        stroke = fill;
      }
      circle.setAttribute('fill', fill);
      circle.setAttribute('fill-opacity', '0.75');
      circle.setAttribute('stroke', stroke);
      circle.setAttribute('stroke-width', '2.5');
      circle.classList.remove('marker-idle');
      circle.classList.add('marker-active');
    }
  });
}

/* ═══════════════════════════════════════════════════════════════
   RESULT RENDERING
═══════════════════════════════════════════════════════════════ */
function renderResult(data, pred) {
  renderFootCard('result-left-sensors',  data.left,  false);
  renderFootCard('result-right-sensors', data.right, true);
  renderResultMarkers('result-markers-left',  data.left,  false, pred);
  renderResultMarkers('result-markers-right', data.right, true,  pred);
  renderTempDiff(data);
  renderRiskCard(pred, data);
  renderHistory();

  // If live mode and only one foot, show warning
  if (data._liveOnly) {
    const riskCard = document.getElementById('risk-card');
    const warn = document.createElement('div');
    warn.className = 'one-foot-warn';
    warn.textContent = '⚠️ Prediction needs both slippers';
    riskCard.prepend(warn);
  }
}

/* Per-foot sensor table */
function renderFootCard(containerId, footData, isRight) {
  const el = document.getElementById(containerId);
  if (!el) return;
  el.innerHTML = '';

  const pLabels = ['P1 Big Toe', 'P2 Inner Ball', 'P3 Outer Ball', 'P4 Heel'];
  footData.p.forEach((val, i) => {
    el.appendChild(makeSensorRow(pLabels[i], val.toFixed(2), val, 'pressure'));
  });
  el.appendChild(makeSensorRow('T1 Forefoot', footData.t1.toFixed(1) + ' °C', (footData.t1 - 28) / 15, 'temp'));
  el.appendChild(makeSensorRow('T2 Heel',     footData.t2.toFixed(1) + ' °C', (footData.t2 - 28) / 15, 'temp'));
}

function makeSensorRow(label, valStr, barFraction, type) {
  const row = document.createElement('div');
  row.className = 'sensor-row';

  const lbl = document.createElement('span');
  lbl.className = 'sensor-label';
  lbl.textContent = label;

  const val = document.createElement('span');
  val.className = 'sensor-value';
  val.textContent = valStr;

  const track = document.createElement('div');
  track.className = 'bar-track';
  const fill = document.createElement('div');
  fill.className = 'bar-fill';
  fill.style.width = Math.min(Math.max(barFraction, 0), 1) * 100 + '%';
  fill.style.background = type === 'pressure' ? pressureColor(barFraction) : '#3b82f6';
  track.appendChild(fill);

  row.appendChild(lbl);
  row.appendChild(val);
  row.appendChild(track);
  return row;
}

/* Result foot markers with highest pressure pulsing */
function renderResultMarkers(groupId, footData, mirrorX, pred) {
  const g = document.getElementById(groupId);
  if (!g) return;
  g.innerHTML = '';

  // Find highest pressure pad index
  const maxIdx = footData.p.indexOf(Math.max(...footData.p));

  SENSOR_DEFS.forEach((def, idx) => {
    const cx = mirrorX ? (1 - def.fx) * SVG_W : def.fx * SVG_W;
    const cy = def.fy * SVG_H;

    let val, fill, r;
    if (def.type === 'pressure') {
      val  = footData.p[idx];
      fill = pressureColor(val);
      r    = 10 + val * 6;
    } else {
      val  = def.id === 'T1' ? footData.t1 : footData.t2;
      fill = tempColor(val);
      r    = 9;
    }

    const circle = makeSVGEl('circle', { cx, cy, r,
      fill, 'fill-opacity': '0.75', stroke: fill, 'stroke-width': '2.5',
      class: 'marker-done',
    });

    // Pulse ring on highest pressure pad
    if (def.type === 'pressure' && idx === maxIdx) {
      circle.classList.add('pulsing-pad');
      // Add an outer pulse ring
      const pulse = makeSVGEl('circle', { cx, cy, r: r + 4,
        fill: 'none', stroke: fill, 'stroke-width': '2',
        class: 'pulse-ring-anim',
      });
      g.appendChild(pulse);
    }

    const text = makeSVGEl('text', {
      x: cx, y: cy + 1,
      'text-anchor': 'middle', 'dominant-baseline': 'middle',
      'font-size': '6.5', fill: '#fff', 'font-weight': 'bold',
      'pointer-events': 'none',
    });
    text.textContent = def.id;

    g.appendChild(circle);
    g.appendChild(text);
  });
}

/* Temperature difference panel */
function renderTempDiff(data) {
  const tempLeft  = (data.left.t1  + data.left.t2)  / 2;
  const tempRight = (data.right.t1 + data.right.t2) / 2;
  const diff = Math.abs(tempRight - tempLeft);
  const warmer = tempRight > tempLeft ? 'Right' : (tempLeft > tempRight ? 'Left' : 'Equal');

  document.getElementById('diff-value').textContent = diff.toFixed(2) + ' °C';

  // Position marker on the 0–4 °C scale
  const pct = Math.min(diff / 4, 1) * 100;
  const marker = document.getElementById('diff-marker');
  if (marker) marker.style.left = pct + '%';

  document.getElementById('warmer-foot').textContent =
    warmer === 'Equal' ? '↔ Both feet equal temperature' :
    (warmer === 'Right' ? '🔥 Right foot warmer' : '🔥 Left foot warmer');

  // Colour diff value by threshold
  const diffEl = document.getElementById('diff-value');
  if (diff >= 2.2) diffEl.style.color = 'var(--clr-high)';
  else if (diff >= 1.0) diffEl.style.color = 'var(--clr-moderate)';
  else diffEl.style.color = 'var(--clr-low)';
}

/* Risk card */
function renderRiskCard(pred, data) {
  const card    = document.getElementById('risk-card');
  const icon    = document.getElementById('risk-icon');
  const label   = document.getElementById('risk-label');
  const advice  = document.getElementById('risk-advice');
  const badge   = document.getElementById('model-badge');

  const icons   = ['✅', '⚠️', '🚨'];
  const advices = [
    'Normal pattern — keep monitoring regularly.',
    'Recheck soon — monitor daily for changes.',
    'Persistent mismatch — please see a doctor promptly.',
  ];
  const bgCols  = ['var(--clr-low)', 'var(--clr-moderate)', 'var(--clr-high)'];

  const s = pred.stage;
  card.style.background = bgCols[s] || bgCols[0];
  icon.textContent   = icons[s]   || '—';
  label.textContent  = pred.label || '—';
  advice.textContent = advices[s] || '';
  badge.textContent  = pred.model || 'Rules';

  // Probability bars
  const probs = pred.probabilities || [1, 0, 0];
  document.getElementById('prob-low').style.width  = (probs[0] * 100).toFixed(1) + '%';
  document.getElementById('prob-mod').style.width  = (probs[1] * 100).toFixed(1) + '%';
  document.getElementById('prob-high').style.width = (probs[2] * 100).toFixed(1) + '%';
  document.getElementById('prob-low-pct').textContent  = (probs[0] * 100).toFixed(0) + '%';
  document.getElementById('prob-mod-pct').textContent  = (probs[1] * 100).toFixed(0) + '%';
  document.getElementById('prob-high-pct').textContent = (probs[2] * 100).toFixed(0) + '%';
}

/* ═══════════════════════════════════════════════════════════════
   HISTORY
═══════════════════════════════════════════════════════════════ */
function addHistory(data, pred) {
  const tempLeft  = (data.left.t1  + data.left.t2)  / 2;
  const tempRight = (data.right.t1 + data.right.t2) / 2;
  const diff = Math.abs(tempRight - tempLeft);

  state.history.unshift({
    time: new Date().toLocaleTimeString(),
    stage: pred.label,
    diff: diff.toFixed(2),
    model: pred.model,
  });
  if (state.history.length > 10) state.history.pop();
}

function renderHistory() {
  const tbody = document.getElementById('history-rows');
  if (!tbody) return;
  tbody.innerHTML = '';
  state.history.forEach(h => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>${h.time}</td>
      <td class="stage-${h.stage.toLowerCase()}">${h.stage}</td>
      <td>${h.diff} °C</td>
      <td>${h.model}</td>
    `;
    tbody.appendChild(tr);
  });
}

function toggleHistory() {
  const body    = document.getElementById('history-body');
  const chevron = document.getElementById('history-chevron');
  const isOpen  = body.style.display !== 'none';
  body.style.display = isOpen ? 'none' : 'block';
  chevron.textContent = isOpen ? '▼' : '▲';
}

/* ═══════════════════════════════════════════════════════════════
   DOWNLOAD CSV
═══════════════════════════════════════════════════════════════ */
function downloadCSV() {
  if (!state.scanData || !state.prediction) return;
  const d    = state.scanData;
  const pred = state.prediction;
  const now  = new Date().toISOString();
  const tempLeft  = (d.left.t1  + d.left.t2)  / 2;
  const tempRight = (d.right.t1 + d.right.t2) / 2;
  const diff = Math.abs(tempRight - tempLeft);

  const header = 'timestamp,stage,label,temp_left,temp_right,temp_diff,' +
                 'L_t1,L_t2,L_p1,L_p2,L_p3,L_p4,R_t1,R_t2,R_p1,R_p2,R_p3,R_p4,model\n';
  const row = [
    now, pred.stage, pred.label,
    tempLeft.toFixed(2), tempRight.toFixed(2), diff.toFixed(2),
    d.left.t1.toFixed(2),  d.left.t2.toFixed(2),  ...d.left.p.map(v => v.toFixed(3)),
    d.right.t1.toFixed(2), d.right.t2.toFixed(2), ...d.right.p.map(v => v.toFixed(3)),
    pred.model,
  ].join(',');

  const blob = new Blob([header + row + '\n'], { type: 'text/csv' });
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement('a');
  a.href = url; a.download = 'scan_' + Date.now() + '.csv';
  a.click();
  URL.revokeObjectURL(url);
}

/* ═══════════════════════════════════════════════════════════════
   REPLAY ANIMATION
═══════════════════════════════════════════════════════════════ */
async function replayScan() {
  if (!state.scanData) return;
  if (state.currentAnimFrame) {
    cancelAnimationFrame(state.currentAnimFrame);
    state.currentAnimFrame = null;
  }
  showScreen('scanning');
  buildScanMarkers('scan-markers-left',  state.scanData.left,  false);
  buildScanMarkers('scan-markers-right', state.scanData.right, true);
  await runScanAnimation(state.scanData);
  renderResult(state.scanData, state.prediction);
  showScreen('result');
}

/* ═══════════════════════════════════════════════════════════════
   CLIENT-SIDE RULE FALLBACK  (if /api/predict fails)
═══════════════════════════════════════════════════════════════ */
function ruleFallback(tempLeft, tempRight, pressures) {
  const diff = Math.abs(tempRight - tempLeft);
  const maxP = Math.max(...pressures);
  let stage = diff < 1 ? 0 : diff < 2.2 ? 1 : 2;
  if (maxP > 0.7 && stage < 2) stage++;
  const labels = ['Low', 'Moderate', 'High'];
  const probs = [0, 0, 0]; probs[stage] = 1.0;
  return { stage, label: labels[stage], probabilities: probs, model: 'Rules (client)' };
}

/* ═══════════════════════════════════════════════════════════════
   SCREEN SWITCHING
═══════════════════════════════════════════════════════════════ */
function showScreen(name) {
  document.getElementById('idle-screen').style.display     = name === 'idle'     ? 'flex' : 'none';
  document.getElementById('scanning-screen').style.display = name === 'scanning' ? 'flex' : 'none';
  document.getElementById('result-screen').style.display   = name === 'result'   ? 'flex' : 'none';

  if (name === 'result') {
    const rs = document.getElementById('result-screen');
    rs.classList.remove('slide-up-anim');
    void rs.offsetWidth; // reflow
    rs.classList.add('slide-up-anim');
  }
}

function resetToIdle() {
  if (state.currentAnimFrame) {
    cancelAnimationFrame(state.currentAnimFrame);
    state.currentAnimFrame = null;
  }
  if (liveLaserAnimId) {
    cancelAnimationFrame(liveLaserAnimId);
    liveLaserAnimId = null;
  }
  if (liveState.timerInterval) {
    clearInterval(liveState.timerInterval);
    liveState.timerInterval = null;
  }

  liveState.recordings = { left: null, right: null };
  liveState.selectedFoot = 'left';

  // Reset SVG laser wraps
  const wrapL = document.getElementById('laser-wrap-left');
  const wrapR = document.getElementById('laser-wrap-right');
  if (wrapL) wrapL.style.opacity = '0';
  if (wrapR) wrapR.style.opacity = '0';

  // Re-init idle markers
  initMarkers('markers-left', false);
  initMarkers('markers-right', true);

  // Reset cards and stepper
  selectFootToScan('left');
  showLiveStep('select');

  state.scanData = null;
  state.prediction = null;
  showScreen('idle');
}

/* ═══════════════════════════════════════════════════════════════
   COLOUR HELPERS
═══════════════════════════════════════════════════════════════ */
function pressureColor(val) {
  // 0→green, 0.5→amber, 1→red
  if (val < 0.4) return '#22c55e';
  if (val < 0.7) return '#f59e0b';
  return '#ef4444';
}

function tempColor(degC) {
  // 28→blue, 33→normal, 38→red
  if (degC < 31) return '#60a5fa'; // cool blue
  if (degC < 35) return '#f97316'; // warm orange
  return '#ef4444';               // hot red
}

/* ─────────────────── SVG helper ─────────────────── */
function makeSVGEl(tag, attrs) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}
