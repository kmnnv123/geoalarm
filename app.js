/* global L */

const sheetEl = document.getElementById('sheet');
const sheetHandleEl = document.getElementById('sheetHandle');

const map = L.map('map', { zoomControl: true }).setView([20, 0], 2);

L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19,
  attribution: '&copy; OpenStreetMap contributors'
}).addTo(map);

const statusEl = document.getElementById('status');
const formEl = document.getElementById('routeForm');
const pickupEl = document.getElementById('pickup');
const dropoffEl = document.getElementById('dropoff');
const pickupSuggestionsEl = document.getElementById('pickupSuggestions');
const dropoffSuggestionsEl = document.getElementById('dropoffSuggestions');
const locFabEl = document.getElementById('locFab');
const progressEl = document.getElementById('progress');
const progressValueEl = document.getElementById('progressValue');
const radiusEl = document.getElementById('radius');
const radiusValueEl = document.getElementById('radiusValue');
const progressRowEl = document.getElementById('progressRow');
const alarmRangeRowEl = document.getElementById('alarmRangeRow');
const alarmRangeBtnEl = document.getElementById('alarmRangeBtn');
const mainGroupEl = document.getElementById('mainGroup');
const alarmGroupEl = document.getElementById('alarmGroup');
const alarmCancelEl = document.getElementById('alarmCancel');
const alarmSetEl = document.getElementById('alarmSet');

const alarmControlsEl = document.getElementById('alarmControls');
const alarmStopEl = document.getElementById('alarmStop');

let start = null; // { lat, lon }
let startMarker = null;
let startAccuracyCircle = null;
let lastStartAccuracyMeters = null;
let destMarker = null;
let destCircle = null;
let routeLine = null;
let routeTrack = null; // { points: Array<[lat, lon]>, segMeters: number[], cumMeters: number[], totalMeters: number }

let wasInsideGeofence = false;
let audioCtx = null;

let alarmIntervalId = null;
let alarmStopped = false;
let lastAlarmTriggerAt = 0;

let hasMovedStartMarker = false;

let hasAdjustedRadius = false;
let isResetting = false;

let isAlarmGroupActive = false;
let alarmPrevRadius = null;

let selectedPickup = null; // { lat, lon, displayName }
let selectedDropoff = null; // { lat, lon, displayName }
let suggestTimer = null;
let suggestAbort = null;

let lastFollowPanAt = 0;
let lastCircleFitAt = 0;

let lastProgressPct = 0;

let geoWatchId = null;
let isUsingLiveLocation = false;

let lastGeoFix = null; // { lat, lon, accuracy, ts }

function recordGeoFix(lat, lon, accuracy) {
  lastGeoFix = {
    lat,
    lon,
    accuracy: Number.isFinite(accuracy) ? accuracy : null,
    ts: Date.now()
  };
}

const SAVED_PICKUPS_KEY = 'gi.savedPickups.v1';
const SAVED_DROPOFFS_KEY = 'gi.savedDropoffs.v1';

function loadSavedPickups() {
  try {
    const raw = localStorage.getItem(SAVED_PICKUPS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((x) => x && Number.isFinite(x.lat) && Number.isFinite(x.lon) && typeof x.displayName === 'string')
      .slice(0, 5);
  } catch {
    return [];
  }
}

function savePickupLocation(item) {
  try {
    const existing = loadSavedPickups();
    const next = [item, ...existing.filter((x) => x.displayName !== item.displayName)].slice(0, 5);
    localStorage.setItem(SAVED_PICKUPS_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
}

function loadSavedDropoffs() {
  try {
    const raw = localStorage.getItem(SAVED_DROPOFFS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((x) => x && Number.isFinite(x.lat) && Number.isFinite(x.lon) && typeof x.displayName === 'string')
      .slice(0, 5);
  } catch {
    return [];
  }
}

function saveDropoffLocation(item) {
  try {
    const existing = loadSavedDropoffs();
    const next = [item, ...existing.filter((x) => x.displayName !== item.displayName)].slice(0, 5);
    localStorage.setItem(SAVED_DROPOFFS_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
}

// Bottom sheet drag state
let sheetTranslateY = 0;
let sheetDragStartY = 0;
let sheetStartTranslateY = 0;
let sheetMaxTranslateY = 0;
let sheetMidTranslateY = 0;
const sheetPeekPx = 220; // visible height when collapsed

function updateFabOffset() {
  const rect = sheetEl.getBoundingClientRect();
  const visible = Math.max(0, rect.height - sheetTranslateY);
  document.documentElement.style.setProperty('--sheet-visible', `${Math.round(visible)}px`);
}

function clamp(v, min, max) {
  return Math.min(max, Math.max(min, v));
}

function computeSheetStops() {
  const rect = sheetEl.getBoundingClientRect();
  const sheetH = rect.height;
  sheetMaxTranslateY = Math.max(0, sheetH - sheetPeekPx);
  sheetMidTranslateY = Math.max(0, Math.round(sheetMaxTranslateY * 0.55));
  sheetTranslateY = clamp(sheetTranslateY, 0, sheetMaxTranslateY);
  sheetEl.style.transform = `translateY(${sheetTranslateY}px)`;
  updateFabOffset();
}

function snapSheet(to) {
  sheetTranslateY = clamp(to, 0, sheetMaxTranslateY);
  sheetEl.style.transition = 'transform 180ms ease-out';
  sheetEl.style.transform = `translateY(${sheetTranslateY}px)`;
  updateFabOffset();
  window.setTimeout(() => {
    sheetEl.style.transition = '';
  }, 200);
}

function snapSheetNearest() {
  const stops = [0, sheetMidTranslateY, sheetMaxTranslateY];
  let best = stops[0];
  let bestDist = Math.abs(sheetTranslateY - best);
  for (const s of stops) {
    const d = Math.abs(sheetTranslateY - s);
    if (d < bestDist) {
      bestDist = d;
      best = s;
    }
  }
  snapSheet(best);
}

function onSheetPointerDown(e) {
  // Only drag from the handle area.
  sheetEl.style.transition = '';
  sheetDragStartY = e.clientY;
  sheetStartTranslateY = sheetTranslateY;
  sheetHandleEl.setPointerCapture(e.pointerId);
}

function onSheetPointerMove(e) {
  if (!sheetHandleEl.hasPointerCapture(e.pointerId)) return;
  const dy = e.clientY - sheetDragStartY;
  sheetTranslateY = clamp(sheetStartTranslateY + dy, 0, sheetMaxTranslateY);
  sheetEl.style.transform = `translateY(${sheetTranslateY}px)`;
  updateFabOffset();
}

function onSheetPointerUp(e) {
  if (!sheetHandleEl.hasPointerCapture(e.pointerId)) return;
  sheetHandleEl.releasePointerCapture(e.pointerId);
  snapSheetNearest();
}

sheetHandleEl.addEventListener('pointerdown', onSheetPointerDown);
sheetHandleEl.addEventListener('pointermove', onSheetPointerMove);
sheetHandleEl.addEventListener('pointerup', onSheetPointerUp);
sheetHandleEl.addEventListener('pointercancel', onSheetPointerUp);

sheetHandleEl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    // Toggle between collapsed and mid.
    const isCollapsed = sheetTranslateY >= sheetMaxTranslateY - 1;
    snapSheet(isCollapsed ? sheetMidTranslateY : sheetMaxTranslateY);
  }
});

window.addEventListener('resize', () => {
  computeSheetStops();
});

// Initialize sheet in collapsed state.
computeSheetStops();
snapSheet(sheetMaxTranslateY);

function clearRouteState() {
  stopAlarmLoop({ hideControls: true });
  alarmStopped = false;
  wasInsideGeofence = false;
  hasMovedStartMarker = false;

  hideProgressUI();
  hideRadiusUI();
  hasAdjustedRadius = false;
  routeTrack = null;

  exitAlarmGroup();

  if (routeLine) {
    map.removeLayer(routeLine);
    routeLine = null;
  }

  if (destCircle) {
    map.removeLayer(destCircle);
    destCircle = null;
  }

  if (destMarker) {
    map.removeLayer(destMarker);
    destMarker = null;
  }
}

function updateAlarmRangeButton() {
  if (!alarmRangeRowEl) return;
  // Only show once both start + destination exist.
  const ready = Boolean(startMarker) && Boolean(destMarker);
  alarmRangeRowEl.hidden = !ready;
}

function enterAlarmGroup() {
  if (!mainGroupEl || !alarmGroupEl) return;
  if (!destMarker) return;

  isAlarmGroupActive = true;
  alarmPrevRadius = Number(radiusEl.value);

  clearSuggestions(pickupSuggestionsEl);
  clearSuggestions(dropoffSuggestionsEl);

  mainGroupEl.hidden = true;
  alarmGroupEl.hidden = false;

  syncRadiusLabel();
}

function exitAlarmGroup() {
  if (!mainGroupEl || !alarmGroupEl) return;
  isAlarmGroupActive = false;
  alarmPrevRadius = null;
  mainGroupEl.hidden = false;
  alarmGroupEl.hidden = true;
}

function clearDropoff({ clearInput = false } = {}) {
  if (clearInput) dropoffEl.value = '';
  selectedDropoff = null;
  clearSuggestions(dropoffSuggestionsEl);
  clearRouteState();
  updateAlarmRangeButton();
}

function clearAllInputsAndReset() {
  pickupEl.value = '';
  dropoffEl.value = '';
  selectedPickup = null;
  selectedDropoff = null;
  clearSuggestions(pickupSuggestionsEl);
  clearSuggestions(dropoffSuggestionsEl);
  clearRouteState();
  updateAlarmRangeButton();
}

async function animateReset() {
  if (isResetting) return;
  isResetting = true;

  try {
    document.body.classList.add('resetting');
    // Let the flash happen before clearing UI.
    await new Promise((r) => window.setTimeout(r, 350));
    clearAllInputsAndReset();
    setStatus('');
    // Return to a clean collapsed state.
    computeSheetStops();
    snapSheet(sheetMaxTranslateY);
    await new Promise((r) => window.setTimeout(r, 350));
  } finally {
    document.body.classList.remove('resetting');
    isResetting = false;
  }
}

function setStatus(message, { isError = false } = {}) {
  statusEl.textContent = message;
  statusEl.classList.toggle('error', isError);
}

function formatDistance(meters) {
  if (!Number.isFinite(meters)) return '';
  if (meters >= 1000) return `${(meters / 1000).toFixed(1)} km`;
  return `${Math.round(meters)} m`;
}

function toRad(deg) {
  return (deg * Math.PI) / 180;
}

function haversineMeters(a, b) {
  // a, b: [lat, lon]
  const R = 6371000;
  const dLat = toRad(b[0] - a[0]);
  const dLon = toRad(b[1] - a[1]);
  const lat1 = toRad(a[0]);
  const lat2 = toRad(b[0]);

  const sinDLat = Math.sin(dLat / 2);
  const sinDLon = Math.sin(dLon / 2);
  const h = sinDLat * sinDLat + Math.cos(lat1) * Math.cos(lat2) * sinDLon * sinDLon;
  const c = 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
  return R * c;
}

async function playAlarm() {
  try {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    if (!AudioContext) return;

    if (!audioCtx) audioCtx = new AudioContext();
    if (audioCtx.state === 'suspended') {
      await audioCtx.resume();
    }

    const now = audioCtx.currentTime;
    const gain = audioCtx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.connect(audioCtx.destination);

    // Simple 3-beep alarm.
    const beep = (startTime, duration, freq) => {
      const osc = audioCtx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, startTime);
      osc.connect(gain);

      // Envelope
      gain.gain.setValueAtTime(0.0001, startTime);
      gain.gain.exponentialRampToValueAtTime(0.25, startTime + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

      osc.start(startTime);
      osc.stop(startTime + duration);
    };

    beep(now + 0.00, 0.25, 880);
    beep(now + 0.35, 0.25, 880);
    beep(now + 0.70, 0.35, 660);

    if (navigator.vibrate) {
      navigator.vibrate([150, 80, 150, 80, 250]);
    }
  } catch {
    // Ignore audio errors (often caused by autoplay restrictions).
  }
}

function setAlarmControlsVisible(visible) {
  if (!alarmControlsEl) return;
  alarmControlsEl.hidden = !visible;
}

function triggerAlarmOnce() {
  const now = performance.now();
  if (now - lastAlarmTriggerAt < 1200) return;
  lastAlarmTriggerAt = now;

  void playAlarm();
  try {
    if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
  } catch {
    // ignore
  }
}

function stopAlarmLoop({ hideControls = false } = {}) {
  if (alarmIntervalId !== null) {
    window.clearInterval(alarmIntervalId);
    alarmIntervalId = null;
  }
  if (hideControls) setAlarmControlsVisible(false);
}

function startAlarmLoop() {
  // Repeat until snoozed or stopped.
  if (alarmIntervalId !== null) return;
  setAlarmControlsVisible(true);

  triggerAlarmOnce();
  const repeatMs = 4500;
  alarmIntervalId = window.setInterval(() => {
    // Keep it honest: only ring if we're still eligible.
    if (alarmStopped) return;
    triggerAlarmOnce();
  }, repeatMs);
}

function checkGeofenceAndAlarm() {
  if (!startMarker || !destCircle) return;

  const startLL = startMarker.getLatLng();
  const destLL = destCircle.getLatLng();
  const radius = destCircle.getRadius();

  const d = haversineMeters([startLL.lat, startLL.lng], [destLL.lat, destLL.lng]);
  const isInside = d <= radius;

  if (!isInside) {
    wasInsideGeofence = false;
    alarmStopped = false;
    stopAlarmLoop({ hideControls: true });
    return;
  }

  // Inside geofence
  if (!wasInsideGeofence) {
    wasInsideGeofence = true;
    setAlarmControlsVisible(true);
  }

  if (alarmStopped) {
    stopAlarmLoop({ hideControls: false });
    return;
  }

  startAlarmLoop();
}

function clamp01(x) {
  return Math.min(1, Math.max(0, x));
}

function buildRouteTrackFromGeoJsonLineString(geojson) {
  const coords = geojson?.coordinates;
  if (!Array.isArray(coords) || coords.length < 2) return null;

  // GeoJSON from OSRM is [lon, lat]
  const points = coords.map((c) => [Number(c[1]), Number(c[0])]);

  const segMeters = [];
  const cumMeters = [0];
  let totalMeters = 0;

  for (let i = 1; i < points.length; i++) {
    const seg = haversineMeters(points[i - 1], points[i]);
    segMeters.push(seg);
    totalMeters += seg;
    cumMeters.push(totalMeters);
  }

  return { points, segMeters, cumMeters, totalMeters };
}

function pointAlongRoute(track, t01) {
  if (!track) return null;
  const t = clamp01(t01);
  const target = track.totalMeters * t;

  // Find first index where cumMeters[i] >= target
  const cum = track.cumMeters;
  let hi = 1;
  while (hi < cum.length && cum[hi] < target) hi++;

  if (hi <= 0) return track.points[0];
  if (hi >= cum.length) return track.points[track.points.length - 1];

  const lo = hi - 1;
  const segLen = track.segMeters[lo] || 0;
  if (segLen <= 0) return track.points[hi];

  const segStartDist = cum[lo];
  const localT = (target - segStartDist) / segLen;

  const a = track.points[lo];
  const b = track.points[hi];
  const lat = a[0] + (b[0] - a[0]) * localT;
  const lon = a[1] + (b[1] - a[1]) * localT;
  return [lat, lon];
}

function stripHtml(html) {
  const tmp = document.createElement('div');
  tmp.innerHTML = html;
  return (tmp.textContent || tmp.innerText || '').trim();
}

function clearSuggestions(listEl) {
  listEl.innerHTML = '';
  listEl.hidden = true;
}

function renderSuggestions(listEl, items, onSelect) {
  listEl.innerHTML = '';

  for (const item of items) {
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'suggestion-btn';
    btn.innerHTML = `<span class="suggestion-text"><span class="suggestion-title">${stripHtml(item.displayName)}</span><span class="suggestion-sub">Tap to select</span></span>`;

    btn.addEventListener('click', () => {
      onSelect(item);
      clearSuggestions(listEl);
    });

    li.appendChild(btn);
    listEl.appendChild(li);
  }

  listEl.hidden = items.length === 0;
}

function iconSvg(name) {
  if (name === 'current') {
    return '<svg class="suggestion-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="currentColor" d="M11 2h2v2.07A8.004 8.004 0 0 1 19.93 11H22v2h-2.07A8.004 8.004 0 0 1 13 19.93V22h-2v-2.07A8.004 8.004 0 0 1 4.07 13H2v-2h2.07A8.004 8.004 0 0 1 11 4.07V2Zm1 4a6 6 0 1 0 0 12 6 6 0 0 0 0-12Zm0 3a3 3 0 1 1 0 6 3 3 0 0 1 0-6Z"/></svg>';
  }
  if (name === 'star') {
    return '<svg class="suggestion-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="currentColor" d="m12 17.27 5.18 3.13-1.39-5.9 4.57-3.96-6.02-.51L12 4l-2.34 6.03-6.02.51 4.57 3.96-1.39 5.9L12 17.27Z"/></svg>';
  }
  return '';
}

function geolocationErrorMessage(err) {
  const code = err?.code;
  if (code === 1) return 'Location permission denied. Enable it in your browser site settings.';
  if (code === 2) return 'Location unavailable. Turn on GPS/location services and try again.';
  if (code === 3) return 'Location request timed out. Try again or move outside.';
  return err?.message || 'Could not get your location. Allow location access and try again.';
}

async function setPickupToCurrentLocation() {
  // Start watching immediately so we can pick up a fix as soon as it arrives.
  selectedPickup = { lat: 0, lon: 0, displayName: 'Current location' };
  pickupEl.value = 'Current location';

  startLiveLocationWatch();

  const p = await getCurrentLocation();
  start = p;
  selectedPickup.lat = p.lat;
  selectedPickup.lon = p.lon;
  upsertStartMarker(p.lat, p.lon, p.accuracy);
  map.setView([p.lat, p.lon], 14);
  setStatus('Pickup set to current location.');
  updateAlarmRangeButton();
}

function startLiveLocationWatch() {
  if (!('geolocation' in navigator)) return;
  isUsingLiveLocation = true;

  if (geoWatchId !== null) return;

  geoWatchId = navigator.geolocation.watchPosition(
    (pos) => {
      const lat = pos.coords.latitude;
      const lon = pos.coords.longitude;
      const accuracy = Number(pos.coords.accuracy);

      recordGeoFix(lat, lon, accuracy);

      start = { lat, lon, accuracy: Number.isFinite(accuracy) ? accuracy : null };
      if (selectedPickup?.displayName === 'Current location') {
        selectedPickup.lat = lat;
        selectedPickup.lon = lon;
      }

      upsertStartMarker(lat, lon, start.accuracy);

      // Don’t fight the simulation slider; only follow during real GPS movement.
      const isSimulating = Boolean(routeTrack) && !progressEl.disabled && !progressRowEl.hidden;
      if (!isSimulating) {
        followStartMarker(lat, lon);
      }
    },
    () => {
      // Silent failure; one-shot location already worked or user denied later.
    },
    {
      enableHighAccuracy: true,
      timeout: 10000,
      maximumAge: 0
    }
  );
}

function stopLiveLocationWatch() {
  isUsingLiveLocation = false;
  if (geoWatchId === null) return;
  try {
    navigator.geolocation.clearWatch(geoWatchId);
  } catch {
    // ignore
  }
  geoWatchId = null;
}

function renderPickupQuickActions() {
  const saved = loadSavedPickups();
  pickupSuggestionsEl.innerHTML = '';

  // Current location
  {
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'suggestion-btn';
    btn.innerHTML = `${iconSvg('current')}<span class="suggestion-text"><span class="suggestion-title">Current location</span><span class="suggestion-sub">Use GPS</span></span>`;
    btn.addEventListener('click', async () => {
      try {
        await setPickupToCurrentLocation();
        clearSuggestions(pickupSuggestionsEl);
        pickupEl.blur();
      } catch (err) {
        setStatus(geolocationErrorMessage(err), { isError: true });
      }
    });
    li.appendChild(btn);
    pickupSuggestionsEl.appendChild(li);
  }

  // Saved locations
  {
    const div = document.createElement('div');
    div.className = 'suggestion-divider';
    div.textContent = 'Saved locations';
    pickupSuggestionsEl.appendChild(div);

    if (saved.length === 0) {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'suggestion-btn';
      btn.disabled = true;
      btn.innerHTML = `${iconSvg('star')}<span class="suggestion-text"><span class="suggestion-title">No saved locations</span><span class="suggestion-sub">Pick a start location to save it</span></span>`;
      li.appendChild(btn);
      pickupSuggestionsEl.appendChild(li);
    } else {
      for (const s of saved) {
        const li = document.createElement('li');
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'suggestion-btn';
        btn.innerHTML = `${iconSvg('star')}<span class="suggestion-text"><span class="suggestion-title">${stripHtml(s.displayName)}</span><span class="suggestion-sub">Saved</span></span>`;
        btn.addEventListener('click', () => {
          selectedPickup = { lat: s.lat, lon: s.lon, displayName: s.displayName };
          pickupEl.value = s.displayName;
          stopLiveLocationWatch();
          start = { lat: s.lat, lon: s.lon, accuracy: null };
          upsertStartMarker(s.lat, s.lon, null);
          map.setView([s.lat, s.lon], 14);
          clearSuggestions(pickupSuggestionsEl);
          pickupEl.blur();
          updateAlarmRangeButton();
        });
        li.appendChild(btn);
        pickupSuggestionsEl.appendChild(li);
      }
    }
  }

  pickupSuggestionsEl.hidden = false;
}

function renderDropoffQuickActions() {
  const saved = loadSavedDropoffs();
  dropoffSuggestionsEl.innerHTML = '';

  const div = document.createElement('div');
  div.className = 'suggestion-divider';
  div.textContent = 'Saved locations';
  dropoffSuggestionsEl.appendChild(div);

  if (saved.length === 0) {
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'suggestion-btn';
    btn.disabled = true;
    btn.innerHTML = `${iconSvg('star')}<span class="suggestion-text"><span class="suggestion-title">No saved locations</span><span class="suggestion-sub">Pick a dropoff to save it</span></span>`;
    li.appendChild(btn);
    dropoffSuggestionsEl.appendChild(li);
  } else {
    for (const s of saved) {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'suggestion-btn';
      btn.innerHTML = `${iconSvg('star')}<span class="suggestion-text"><span class="suggestion-title">${stripHtml(s.displayName)}</span><span class="suggestion-sub">Saved</span></span>`;
      btn.addEventListener('click', () => {
        selectedDropoff = { lat: s.lat, lon: s.lon, displayName: s.displayName };
        dropoffEl.value = s.displayName;
        clearSuggestions(dropoffSuggestionsEl);
        dropoffEl.blur();
        formEl.requestSubmit();
      });
      li.appendChild(btn);
      dropoffSuggestionsEl.appendChild(li);
    }
  }

  dropoffSuggestionsEl.hidden = false;
}

// If the input is already focused, a second tap won't fire focus.
// So we also reopen dropdowns on pointerdown when appropriate.
pickupEl.addEventListener('pointerdown', () => {
  const q = pickupEl.value.trim();
  if (q.length === 0 && pickupSuggestionsEl.hidden) {
    renderPickupQuickActions();
  }
});

dropoffEl.addEventListener('pointerdown', () => {
  const q = dropoffEl.value.trim();
  if (q.length === 0 && dropoffSuggestionsEl.hidden) {
    renderDropoffQuickActions();
  }
});

function getSearchBiasCenter() {
  const ll = startMarker?.getLatLng?.();
  if (ll && Number.isFinite(ll.lat) && Number.isFinite(ll.lng)) {
    return { lat: ll.lat, lon: ll.lng };
  }
  if (start && Number.isFinite(start.lat) && Number.isFinite(start.lon)) {
    return { lat: start.lat, lon: start.lon };
  }
  if (lastGeoFix && Number.isFinite(lastGeoFix.lat) && Number.isFinite(lastGeoFix.lon)) {
    return { lat: lastGeoFix.lat, lon: lastGeoFix.lon };
  }
  return null;
}

function applyNominatimBias(url, query) {
  const center = getSearchBiasCenter();
  if (!center) return;

  const q = String(query || '').trim();
  const isShort = q.length > 0 && q.length <= 5;

  // Use a wider box when bounded so partial queries stay local.
  const km = isShort ? 800 : 300;
  const lat = center.lat;
  const lon = center.lon;
  const latDelta = km / 111;
  const cos = Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  const lonDelta = km / (111 * cos);

  const left = lon - lonDelta;
  const right = lon + lonDelta;
  const top = lat + latDelta;
  const bottom = lat - latDelta;

  // Nominatim viewbox: left,top,right,bottom
  url.searchParams.set('viewbox', `${left},${top},${right},${bottom}`);
  if (isShort) url.searchParams.set('bounded', '1');
}

async function fetchSuggestions(query) {
  if (suggestAbort) suggestAbort.abort();
  suggestAbort = new AbortController();

  const url = new URL('https://nominatim.openstreetmap.org/search');
  url.searchParams.set('q', query);
  url.searchParams.set('format', 'json');
  url.searchParams.set('limit', '5');
  applyNominatimBias(url, query);

  const res = await fetch(url, {
    signal: suggestAbort.signal,
    headers: {
      Accept: 'application/json'
    }
  });

  if (!res.ok) return [];
  const data = await res.json();
  if (!Array.isArray(data)) return [];

  return data
    .filter((d) => d && d.display_name && d.lat && d.lon)
    .map((d) => ({
      displayName: d.display_name,
      lat: Number(d.lat),
      lon: Number(d.lon)
    }));
}

async function getCurrentLocation() {
  setStatus('Getting your location…');

  if (!('geolocation' in navigator)) {
    throw new Error('Geolocation is not supported by this browser.');
  }

  const isLocalhost = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  const isSecure = window.isSecureContext || location.protocol === 'https:' || isLocalhost;
  if (!isSecure) {
    throw new Error('Location requires HTTPS (or localhost). Open this app via http://localhost (not file://).');
  }

  // If we already have a very recent fix (from watchPosition), use it immediately.
  if (lastGeoFix && Date.now() - lastGeoFix.ts < 15_000) {
    return { lat: lastGeoFix.lat, lon: lastGeoFix.lon, accuracy: lastGeoFix.accuracy };
  }

  const request = (options) => new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(resolve, reject, options);
  });

  // 1) Fast attempt: allow cached values and avoid forcing high accuracy.
  // This usually resolves in <1s on mobile and is enough to place the marker.
  let position;
  try {
    position = await request({
      enableHighAccuracy: false,
      timeout: 4000,
      maximumAge: 60_000
    });
  } catch (err) {
    // 2) Retry: force high accuracy.
    try {
      position = await request({
        enableHighAccuracy: true,
        timeout: 12_000,
        maximumAge: 0
      });
    } catch (err2) {
      // 3) Last resort: if we have any last known fix, use it instead of failing hard.
      if (lastGeoFix) {
        return { lat: lastGeoFix.lat, lon: lastGeoFix.lon, accuracy: lastGeoFix.accuracy };
      }
      throw err2;
    }
  }

  const lat = position.coords.latitude;
  const lon = position.coords.longitude;
  const accuracy = Number(position.coords.accuracy);

  recordGeoFix(lat, lon, accuracy);

  return { lat, lon, accuracy: Number.isFinite(accuracy) ? accuracy : null };
}

function upsertStartMarker(lat, lon, accuracyMeters) {
  const ll = [lat, lon];

  // If the marker starts moving, hide the GPS accuracy circle (it becomes noisy/jittery).
  if (startMarker && !hasMovedStartMarker) {
    const prev = startMarker.getLatLng();
    const movedMeters = haversineMeters([prev.lat, prev.lng], [lat, lon]);
    if (movedMeters >= 12) {
      hasMovedStartMarker = true;
      if (startAccuracyCircle) {
        map.removeLayer(startAccuracyCircle);
        startAccuracyCircle = null;
      }
    }
  }

  if (accuracyMeters === null) {
    lastStartAccuracyMeters = null;
  } else if (accuracyMeters !== undefined) {
    const a = Number(accuracyMeters);
    lastStartAccuracyMeters = Number.isFinite(a) ? a : null;
  }

  if (!startMarker) {
    startMarker = L.marker(ll, {
      keyboard: false,
      icon: L.divIcon({
        className: 'gps-puck-icon',
        html: '<div class="gps-puck" aria-hidden="true"></div>',
        iconSize: [30, 30],
        iconAnchor: [15, 15]
      })
    }).addTo(map);
  } else {
    startMarker.setLatLng(ll);
  }

  if (!hasMovedStartMarker && Number.isFinite(lastStartAccuracyMeters) && lastStartAccuracyMeters > 0) {
    if (!startAccuracyCircle) {
      startAccuracyCircle = L.circle(ll, {
        radius: lastStartAccuracyMeters,
        color: '#2563eb',
        fillColor: '#2563eb',
        fillOpacity: 0.08,
        weight: 1,
        opacity: 0.55
      }).addTo(map);
    } else {
      startAccuracyCircle.setLatLng(ll);
      startAccuracyCircle.setRadius(lastStartAccuracyMeters);
    }
  } else if (startAccuracyCircle) {
    map.removeLayer(startAccuracyCircle);
    startAccuracyCircle = null;
  }

  checkGeofenceAndAlarm();
}

function followStartMarker(lat, lon) {
  const now = performance.now();
  if (now - lastFollowPanAt < 80) return;
  lastFollowPanAt = now;

  // Keep current zoom; just pan so the marker stays centered.
  map.panTo([lat, lon], { animate: true, duration: 0.25 });
}

function fitToDestCircle() {
  if (!destCircle) return;
  const now = performance.now();
  if (now - lastCircleFitAt < 120) return;
  lastCircleFitAt = now;

  const padded = destCircle.getBounds().pad(0.12);
  map.fitBounds(padded, {
    padding: [24, 24],
    maxZoom: 16,
    animate: true,
    duration: 0.25
  });
}

function upsertDestMarker(lat, lon) {
  const ll = [lat, lon];
  if (!destMarker) {
    destMarker = L.circleMarker(ll, {
      radius: 7,
      color: '#dc2626',
      fillColor: '#dc2626',
      fillOpacity: 1,
      weight: 2
    }).addTo(map);
  } else {
    destMarker.setLatLng(ll);
  }
}

function upsertDestCircle(lat, lon, radiusMeters) {
  const ll = [lat, lon];
  if (!destCircle) {
    destCircle = L.circle(ll, {
      radius: radiusMeters,
      color: '#dc2626',
      fillColor: '#dc2626',
      fillOpacity: 0.15,
      weight: 2
    }).addTo(map);
  } else {
    destCircle.setLatLng(ll);
    destCircle.setRadius(radiusMeters);
  }

  checkGeofenceAndAlarm();
}

function upsertRouteLine(geojson) {
  if (routeLine) {
    map.removeLayer(routeLine);
  }

  routeLine = L.geoJSON(geojson, {
    style: {
      color: '#2563eb',
      weight: 5,
      opacity: 0.95
    }
  }).addTo(map);

  map.fitBounds(routeLine.getBounds(), { padding: [18, 18] });
}

function resetProgressUI() {
  progressEl.value = '0';
  progressEl.disabled = true;
  progressValueEl.textContent = '0%';
  updateSliderFill(progressEl);
  lastProgressPct = 0;
}

function enableProgressUI() {
  progressEl.disabled = false;
  updateSliderFill(progressEl);
}

function hideProgressUI() {
  resetProgressUI();
  progressRowEl.hidden = true;
}

function showProgressUI() {
  progressRowEl.hidden = false;
}

function resetRadiusUI() {
  const r = Number(radiusEl.value);
  if (radiusValueEl) radiusValueEl.textContent = formatDistance(r) || `${r} m`;
}

function enableRadiusUI() {
  // no-op (radius slider UI removed)
}

function hideRadiusUI() {
  resetRadiusUI();
}

function showRadiusUI() {
  // no-op (radius slider UI removed)
}

function updateSliderFill(sliderEl) {
  if (!sliderEl) return;
  const min = Number(sliderEl.min ?? 0);
  const max = Number(sliderEl.max ?? 100);
  const value = Number(sliderEl.value ?? 0);
  if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) return;
  const v = Number.isFinite(value) ? value : min;
  const pct = ((v - min) / (max - min)) * 100;
  const clamped = Math.min(100, Math.max(0, pct));
  sliderEl.style.setProperty('--fill', `${clamped}%`);
}

function syncRadiusLabel() {
  const maxR = 2000;
  const minR = 50;
  const raw = Number(radiusEl.value);
  const r = Number.isFinite(raw) ? Math.min(maxR, Math.max(minR, raw)) : 500;
  if (String(radiusEl.value) !== String(r)) radiusEl.value = String(r);
  if (radiusValueEl) radiusValueEl.textContent = formatDistance(r) || `${r} m`;
  updateSliderFill(radiusEl);
}

async function geocodePlace(query) {
  const url = new URL('https://nominatim.openstreetmap.org/search');
  url.searchParams.set('q', query);
  url.searchParams.set('format', 'json');
  url.searchParams.set('limit', '1');
  applyNominatimBias(url, query);

  const res = await fetch(url, {
    headers: {
      // Nominatim etiquette: identify your app.
      'Accept': 'application/json'
    }
  });

  if (!res.ok) {
    throw new Error('Geocoding failed.');
  }

  const data = await res.json();
  if (!Array.isArray(data) || data.length === 0) {
    throw new Error('Destination not found. Try a more specific name.');
  }

  const item = data[0];
  return {
    lat: Number(item.lat),
    lon: Number(item.lon),
    displayName: item.display_name
  };
}

async function routeDriving(startPoint, endPoint) {
  const base = 'https://router.project-osrm.org/route/v1/driving/';
  const coords = `${startPoint.lon},${startPoint.lat};${endPoint.lon},${endPoint.lat}`;
  const url = new URL(base + coords);
  url.searchParams.set('overview', 'full');
  url.searchParams.set('geometries', 'geojson');

  const res = await fetch(url);
  if (!res.ok) {
    throw new Error('Routing failed.');
  }

  const data = await res.json();
  if (!data || data.code !== 'Ok' || !Array.isArray(data.routes) || data.routes.length === 0) {
    throw new Error('No route found.');
  }

  return data.routes[0];
}

async function ensureStart() {
  if (start) return start;
  start = await getCurrentLocation();
  upsertStartMarker(start.lat, start.lon, start.accuracy);
  map.setView([start.lat, start.lon], 14);
  startLiveLocationWatch();
  setStatus('Start set to your current location.');
  updateAlarmRangeButton();
  return start;
}

async function handleRouteSubmit(e) {
  e.preventDefault();

  const pickupText = pickupEl.value.trim();
  const dropoffText = dropoffEl.value.trim();
  if (!dropoffText) return;

  try {
    setStatus('Finding destination…');
    clearRouteState();
    clearSuggestions(pickupSuggestionsEl);
    clearSuggestions(dropoffSuggestionsEl);

    let startPoint;
    if (!pickupText) {
      startPoint = await ensureStart();
    } else if (selectedPickup && pickupText === selectedPickup.displayName) {
      startPoint = { lat: selectedPickup.lat, lon: selectedPickup.lon };
      if (selectedPickup.displayName !== 'Current location') stopLiveLocationWatch();
    } else {
      const p = await geocodePlace(pickupText);
      selectedPickup = p;
      startPoint = { lat: p.lat, lon: p.lon };
      stopLiveLocationWatch();
      start = { lat: p.lat, lon: p.lon, accuracy: null };
    }

    const dest = (selectedDropoff && dropoffText === selectedDropoff.displayName)
      ? selectedDropoff
      : await geocodePlace(dropoffText);

    selectedDropoff = dest;

    upsertDestMarker(dest.lat, dest.lon);
    hideRadiusUI();
    syncRadiusLabel();
    upsertDestCircle(dest.lat, dest.lon, Number(radiusEl.value));
    updateAlarmRangeButton();

    setStatus('Calculating route…');
    const route = await routeDriving(startPoint, { lat: dest.lat, lon: dest.lon });

    upsertRouteLine(route.geometry);

    routeTrack = buildRouteTrackFromGeoJsonLineString(route.geometry);
    if (routeTrack) {
      // Ensure the simulated position starts at the beginning of the route.
      const p0 = pointAlongRoute(routeTrack, 0);
      if (p0) upsertStartMarker(p0[0], p0[1], lastStartAccuracyMeters);

      // Only show the progress slider after radius is adjusted.
      if (hasAdjustedRadius) {
        showProgressUI();
        enableProgressUI();
      }
    }

    const total = `${formatDistance(route.distance)} • ${Math.round(route.duration / 60)} min`;
    setStatus(`${dest.displayName} — ${total}`);
  } catch (err) {
    setStatus(err?.message || 'Something went wrong.', { isError: true });
  }
}

formEl.addEventListener('submit', handleRouteSubmit);

if (alarmRangeBtnEl) {
  alarmRangeBtnEl.addEventListener('click', () => {
    enterAlarmGroup();
  });
}

if (radiusEl) {
  radiusEl.addEventListener('input', () => {
    syncRadiusLabel();
    if (!destMarker) return;
    const ll = destMarker.getLatLng();
    upsertDestCircle(ll.lat, ll.lng, Number(radiusEl.value));
    if (isAlarmGroupActive) fitToDestCircle();
  });
}

if (alarmCancelEl) {
  alarmCancelEl.addEventListener('click', () => {
    if (alarmPrevRadius !== null) {
      radiusEl.value = String(alarmPrevRadius);
      syncRadiusLabel();
      if (destMarker) {
        const ll = destMarker.getLatLng();
        upsertDestCircle(ll.lat, ll.lng, Number(radiusEl.value));
        if (isAlarmGroupActive) fitToDestCircle();
      }
    }
    exitAlarmGroup();
  });
}

if (alarmSetEl) {
  alarmSetEl.addEventListener('click', () => {
    // Confirm radius choice.
    hasAdjustedRadius = true;
    if (routeTrack) {
      showProgressUI();
      enableProgressUI();
    }
    exitAlarmGroup();
  });
}

if (alarmStopEl) {
  alarmStopEl.addEventListener('click', () => {
    alarmStopped = true;
    stopAlarmLoop({ hideControls: true });
  });
}

dropoffEl.addEventListener('dblclick', () => {
  clearDropoff({ clearInput: true });
  setStatus('Dropoff cleared.');
});

function wireAutocomplete(inputEl, listEl, setSelected, onSelected) {
  inputEl.addEventListener('input', () => {
    setSelected(null);
    const q = inputEl.value.trim();

    if (suggestTimer) {
      window.clearTimeout(suggestTimer);
      suggestTimer = null;
    }

    if (q.length < 3) {
      // For pickup field, show quick actions when empty.
      if (inputEl === pickupEl && q.length === 0) {
        renderPickupQuickActions();
      } else if (inputEl === dropoffEl && q.length === 0) {
        renderDropoffQuickActions();
      } else {
        clearSuggestions(listEl);
      }
      return;
    }

    suggestTimer = window.setTimeout(async () => {
      try {
        const items = await fetchSuggestions(q);
        renderSuggestions(listEl, items, (item) => {
          const picked = { lat: item.lat, lon: item.lon, displayName: item.displayName };
          setSelected(picked);
          inputEl.value = item.displayName;
          inputEl.blur();
          if (inputEl === pickupEl) {
            savePickupLocation(picked);
            stopLiveLocationWatch();
            start = { lat: picked.lat, lon: picked.lon, accuracy: null };
            upsertStartMarker(picked.lat, picked.lon, null);
            map.setView([picked.lat, picked.lon], 14);
            updateAlarmRangeButton();
          }
          if (inputEl === dropoffEl) {
            saveDropoffLocation(picked);
          }
          if (onSelected) onSelected();
        });
      } catch {
        // Ignore suggestion errors.
      }
    }, 250);
  });

  if (inputEl === pickupEl) {
    inputEl.addEventListener('focus', () => {
      const q = inputEl.value.trim();
      if (q.length === 0) {
        renderPickupQuickActions();
      }
    });
  }

  if (inputEl === dropoffEl) {
    inputEl.addEventListener('focus', () => {
      const q = inputEl.value.trim();
      if (q.length === 0) {
        renderDropoffQuickActions();
      }
    });
  }

  inputEl.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') clearSuggestions(listEl);
    if (e.key === 'Enter') clearSuggestions(listEl);
  });

  document.addEventListener('click', (e) => {
    if (!e.target) return;
    if (e.target === inputEl || listEl.contains(e.target)) return;
    clearSuggestions(listEl);
  });
}

wireAutocomplete(pickupEl, pickupSuggestionsEl, (v) => { selectedPickup = v; }, null);
wireAutocomplete(dropoffEl, dropoffSuggestionsEl, (v) => { selectedDropoff = v; }, () => {
  // Uber-like: selecting a dropoff immediately routes.
  formEl.requestSubmit();
});

// Tap/click away closes any open dropdowns.
document.addEventListener('pointerdown', (e) => {
  const t = e.target;
  if (!t) return;

  const inPickup = t === pickupEl || pickupSuggestionsEl.contains(t) || pickupEl.closest('.input-wrap')?.contains(t);
  const inDropoff = t === dropoffEl || dropoffSuggestionsEl.contains(t) || dropoffEl.closest('.input-wrap')?.contains(t);

  if (!inPickup) clearSuggestions(pickupSuggestionsEl);
  if (!inDropoff) clearSuggestions(dropoffSuggestionsEl);
});

locFabEl.addEventListener('click', async () => {
  try {
    await setPickupToCurrentLocation();
    hideProgressUI();
    routeTrack = null;
    wasInsideGeofence = false;
  } catch (err) {
    setStatus(
      geolocationErrorMessage(err),
      { isError: true }
    );
  }
});

progressEl.addEventListener('input', () => {
  const value = Number(progressEl.value);
  progressValueEl.textContent = `${value}%`;
  updateSliderFill(progressEl);

  if (!routeTrack) return;
  const p = pointAlongRoute(routeTrack, value / 100);
  if (!p) return;

  // Move “my location” marker along the route toward the destination.
  upsertStartMarker(p[0], p[1], lastStartAccuracyMeters);

  // Auto-follow while simulating movement.
  followStartMarker(p[0], p[1]);

  // Reset the app when progress reaches 100%.
  if (value >= 100 && lastProgressPct < 100 && !isResetting) {
    void animateReset();
  }

  lastProgressPct = value;
});



// Try to set start automatically (non-blocking).
(async () => {
  try {
    start = await getCurrentLocation();
    upsertStartMarker(start.lat, start.lon, start.accuracy);
    map.setView([start.lat, start.lon], 14);
    startLiveLocationWatch();
    setStatus('');
    hideProgressUI();
    hideRadiusUI();
    clearSuggestions(pickupSuggestionsEl);
    clearSuggestions(dropoffSuggestionsEl);
    updateAlarmRangeButton();
  } catch {
    setStatus('');
    hideProgressUI();
    hideRadiusUI();
    clearSuggestions(pickupSuggestionsEl);
    clearSuggestions(dropoffSuggestionsEl);
    updateAlarmRangeButton();
  }
})();
