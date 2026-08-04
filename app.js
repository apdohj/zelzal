/* ===== مراقب الزلازل =====
   مصادر البيانات: USGS (دولي) + EMSC (أوروبا والشرق الأوسط)
*/
'use strict';

/* ---------- الإعدادات والمناطق ---------- */
const REGIONS = {
  global:     { name: 'العالم', bbox: null },
  middleEast: { name: 'الشرق الأوسط', bbox: { minlat: 10, maxlat: 46, minlon: 20, maxlon: 66 } },
  turkey:     { name: 'تركيا واليونان', bbox: { minlat: 33, maxlat: 43, minlon: 19, maxlon: 45 } },
  iran:       { name: 'إيران', bbox: { minlat: 24, maxlat: 40, minlon: 44, maxlon: 64 } },
  arabia:     { name: 'شبه الجزيرة العربية', bbox: { minlat: 12, maxlat: 32, minlon: 34, maxlon: 60 } },
  egypt:      { name: 'مصر', bbox: { minlat: 22, maxlat: 32, minlon: 24, maxlon: 36 } },
};

const TIMEFRAMES = {
  hour:  { label: 'آخر ساعة', hours: 1 },
  day:   { label: 'آخر يوم', hours: 24 },
  week:  { label: 'آخر أسبوع', hours: 168 },
  month: { label: 'آخر شهر', hours: 720 },
};

const REFRESH_MS = 60000;

/* ---------- الحالة ---------- */
let quakes = [];
let selectedId = null;
let autoRefresh = true;
let refreshTimer = null;
let loading = false;

/* ---------- عناصر DOM ---------- */
const $ = (id) => document.getElementById(id);
const els = {
  source: $('source'), region: $('region'), timeframe: $('timeframe'), minmag: $('minmag'),
  refreshBtn: $('refreshBtn'), autoBtn: $('autoBtn'),
  statusBar: $('statusBar'), statusText: $('statusText'), lastUpdate: $('lastUpdate'),
  clock: $('clock'),
  statCount: $('statCount'), statMax: $('statMax'), statDepth: $('statDepth'), statLatest: $('statLatest'),
  map: $('map'), detailBox: $('detailBox'), quakeBody: $('quakeBody'),
  searchInput: $('searchInput'), tableEmpty: $('tableEmpty'),
  modal: $('modal'), modalCard: $('modalCard'),
};

/* ---------- الخريطة ---------- */
const map = L.map('map', { zoomControl: true, attributionControl: true, worldCopyJump: true }).setView([28, 35], 4);
L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png', {
  maxZoom: 19,
  subdomains: 'abcd',
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> &copy; <a href="https://carto.com/">CARTO</a>',
}).addTo(map);
L.control.zoom({ position: 'bottomleft' }).addTo(map);
const markerLayer = L.layerGroup().addTo(map);

/* ---------- أدوات مساعدة ---------- */
function fmtUTC(ms) {
  return new Date(ms).toLocaleString('en-GB', { timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }) + ' UTC';
}
function fmtLocal(ms) {
  return new Date(ms).toLocaleString('en-GB', { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
}
function num(v, d = 2) {
  return (v === null || v === undefined || isNaN(v)) ? '--' : Number(v).toLocaleString('en-US', { maximumFractionDigits: d });
}
function magClass(m) {
  if (m >= 6) return 'mag-4';
  if (m >= 5) return 'mag-3';
  if (m >= 4) return 'mag-2';
  if (m >= 3) return 'mag-1';
  return 'mag-0';
}
function sevInfo(m) {
  if (m >= 7) return { cls: 'sev-4', txt: 'مدمر - شديد جدًا', pct: 100 };
  if (m >= 6) return { cls: 'sev-3', txt: 'قوي جدًا - عنيف', pct: 85 };
  if (m >= 5) return { cls: 'sev-2', txt: 'قوي - قد يسبب أضرارًا', pct: 70 };
  if (m >= 4) return { cls: 'sev-1', txt: 'متوسط - يشعر به أغلب الناس', pct: 50 };
  if (m >= 3) return { cls: 'sev-0', txt: 'خفيف - يشعر به البعض', pct: 30 };
  return { cls: 'sev-0', txt: 'خفيف جدًا - نادرًا ما يُشعر به', pct: 15 };
}
function guessCountry(place) {
  if (!place) return 'غير محدد';
  const parts = place.split(',').map((s) => s.trim()).filter(Boolean);
  return parts.length > 1 ? parts[parts.length - 1] : place;
}

/* ---------- بناء عناوين API ---------- */
function buildParams() {
  const reg = REGIONS[els.region.value];
  const tf = TIMEFRAMES[els.timeframe.value];
  const end = new Date();
  const start = new Date(end.getTime() - tf.hours * 3600000);
  const p = {
    starttime: start.toISOString().replace(/\.\d{3}Z$/, 'Z'),
    endtime: end.toISOString().replace(/\.\d{3}Z$/, 'Z'),
    minmag: els.minmag.value,
  };
  if (reg.bbox) {
    p.minlat = reg.bbox.minlat; p.maxlat = reg.bbox.maxlat;
    p.minlon = reg.bbox.minlon; p.maxlon = reg.bbox.maxlon;
  }
  return p;
}

function usgsUrl(p) {
  const q = new URLSearchParams();
  q.set('format', 'geojson');
  q.set('starttime', p.starttime);
  q.set('endtime', p.endtime);
  q.set('minmagnitude', p.minmag);
  q.set('orderby', 'time');
  if (p.minlat !== undefined) {
    q.set('minlatitude', p.minlat); q.set('maxlatitude', p.maxlat);
    q.set('minlongitude', p.minlon); q.set('maxlongitude', p.maxlon);
  }
  return 'https://earthquake.usgs.gov/fdsnws/event/1/query?' + q.toString();
}
function emscUrl(p) {
  const q = new URLSearchParams();
  q.set('format', 'json');
  q.set('starttime', p.starttime);
  q.set('endtime', p.endtime);
  q.set('minmag', p.minmag);
  if (p.minlat !== undefined) {
    q.set('minlatitude', p.minlat); q.set('maxlatitude', p.maxlat);
    q.set('minlongitude', p.minlon); q.set('maxlongitude', p.maxlon);
  }
  return 'https://www.seismicportal.eu/fdsnws/event/1/query?' + q.toString();
}

/* ---------- جلب البيانات ---------- */
async function fetchJson(url) {
  const r = await fetch(url, { headers: { 'Accept': 'application/json' } });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}

function normalizeUsgs(feature) {
  const props = feature.properties;
  const [lon, lat, depth] = feature.geometry.coordinates;
  return {
    id: 'usgs-' + props.net + props.code,
    source: 'usgs', sourceLabel: 'USGS',
    time: props.time,
    mag: props.mag,
    magType: props.magType || '--',
    depth,
    lat, lon,
    place: props.place || 'غير محدد',
    country: guessCountry(props.place),
    url: props.url || 'https://earthquake.usgs.gov',
    status: props.status || '--',
    tsunami: props.tsunami,
    alert: props.alert || null,
    felt: props.felt,
    sig: props.sig,
    rms: props.rms,
    gap: props.gap,
    nst: props.nst,
    title: props.title || '',
  };
}

function normalizeEmsc(feature) {
  const props = feature.properties;
  return {
    id: 'emsc-' + props.unid,
    source: 'emsc', sourceLabel: 'EMSC',
    time: Date.parse(props.time),
    mag: props.mag,
    magType: props.magtype || '--',
    depth: props.depth,
    lat: props.lat, lon: props.lon,
    place: props.flynn_region || 'غير محدد',
    country: guessCountry(props.flynn_region),
    url: 'https://www.emsc-csem.org/Earthquake_information/earthquake.php?id=' + (props.source_id || props.unid),
    status: 'reviewed',
    tsunami: null, alert: null, felt: null, sig: null,
    rms: null, gap: null, nst: null,
    title: (props.flynn_region || '') + ' - EMSC',
  };
}

function dedupe(list) {
  const seen = new Set();
  const out = [];
  const keyOf = (q) => Math.round(q.lat * 100) / 100 + ',' + Math.round(q.lon * 100) / 100 + ',' + Math.round(q.time / 300000);
  // USGS أولوية ثم EMSC
  const sorted = [...list].sort((a, b) => (a.source === 'usgs' ? -1 : 1));
  for (const q of sorted) {
    const k = keyOf(q);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(q);
  }
  return out.sort((a, b) => b.time - a.time);
}

async function loadData() {
  if (loading) return;
  loading = true;
  els.refreshBtn.disabled = true;
  setStatus('جارٍ جلب البيانات من ' + sourceNames() + '...', '');

  const p = buildParams();
  const sources = [];
  if (els.source.value === 'usgs' || els.source.value === 'both') sources.push('usgs');
  if (els.source.value === 'emsc' || els.source.value === 'both') sources.push('emsc');

  const results = await Promise.all(sources.map(async (s) => {
    try {
      const data = await fetchJson(s === 'usgs' ? usgsUrl(p) : emscUrl(p));
      const feats = (data && data.features) || [];
      return { source: s, ok: true, list: feats.map(s === 'usgs' ? normalizeUsgs : normalizeEmsc), count: feats.length };
    } catch (e) {
      console.error('فشل المصدر', s, e);
      return { source: s, ok: false, list: [], count: 0 };
    }
  }));

  loading = false;
  els.refreshBtn.disabled = false;

  const okCount = results.filter((r) => r.ok).length;
  if (okCount === 0) {
    setStatus('تعذّر الاتصال بمصادر البيانات. تحقق من اتصال الإنترنت.', '', true);
    return;
  }

  quakes = dedupe(results.flatMap((r) => r.list));
  selectedId = null;

  const parts = results.map((r) => (r.ok ? r.source.toUpperCase() + ': ' + r.count + ' زلزال' : r.source.toUpperCase() + ': تعذّر')).join('  •  ');
  const now = new Date();
  setStatus('✅ ' + parts, 'آخر تحديث: ' + now.toLocaleTimeString('en-GB'), false);

  renderAll();
}

function sourceNames() {
  const v = els.source.value;
  if (v === 'usgs') return 'USGS';
  if (v === 'emsc') return 'EMSC';
  return 'USGS و EMSC';
}

function setStatus(msg, tail, isError) {
  els.statusText.textContent = msg;
  els.lastUpdate.textContent = tail || '';
  els.statusBar.classList.toggle('error', isError);
}

/* ---------- العرض ---------- */
function renderAll() {
  renderStats();
  renderMap();
  renderTable();
  if (!selectedId && quakes.length) selectQuake(quakes[0].id);
}

function renderStats() {
  if (!quakes.length) {
    els.statCount.textContent = '0';
    els.statMax.textContent = '--';
    els.statDepth.textContent = '--';
    els.statLatest.textContent = '--';
    return;
  }
  els.statCount.textContent = quakes.length;
  const max = quakes.reduce((a, b) => (b.mag > a.mag ? b : a));
  els.statMax.textContent = num(max.mag) + ' درجة';
  const avgDepth = quakes.reduce((s, q) => s + q.depth, 0) / quakes.length;
  els.statDepth.textContent = num(avgDepth, 0) + ' كم';
  els.statLatest.textContent = fmtLocal(quakes[0].time);
}

function magColor(m) {
  if (m >= 6) return '#a855f7';
  if (m >= 5) return '#ef4444';
  if (m >= 4) return '#fb923c';
  if (m >= 3) return '#facc15';
  return '#22c55e';
}

function renderMap() {
  markerLayer.clearLayers();
  if (!quakes.length) return;

  const bounds = [];
  for (const q of quakes) {
    const r = 5 + q.mag * 2.4;
    const m = L.circleMarker([q.lat, q.lon], {
      radius: r,
      color: '#fff',
      weight: 1.5,
      fillColor: magColor(q.mag),
      fillOpacity: 0.75,
    });
    m.bindPopup(
      `<b>${esc(q.place)}</b><br>` +
      `<span style="color:${magColor(q.mag)};font-weight:800;font-size:16px">⬤ ${num(q.mag)}</span> درجات<br>` +
      `⏰ ${fmtLocal(q.time)}<br>` +
      `🧭 العمق: ${num(q.depth, 0)} كم`
    );
    m.on('click', () => selectQuake(q.id));
    markerLayer.addLayer(m);
    bounds.push([q.lat, q.lon]);
  }

  const reg = REGIONS[els.region.value];
  if (reg.bbox) {
    map.fitBounds([[reg.bbox.minlat, reg.bbox.minlon], [reg.bbox.maxlat, reg.bbox.maxlon]], { padding: [20, 20] });
  } else if (bounds.length > 1) {
    map.fitBounds(L.latLngBounds(bounds).pad(0.08), { maxZoom: 6 });
  } else if (bounds.length === 1) {
    map.setView(bounds[0], 5);
  }
}

function esc(s) {
  const d = document.createElement('div');
  d.textContent = s == null ? '' : String(s);
  return d.innerHTML;
}

function renderTable() {
  const term = (els.searchInput.value || '').trim().toLowerCase();
  const list = quakes.filter((q) =>
    !term || q.place.toLowerCase().includes(term) || q.country.toLowerCase().includes(term)
  );

  els.quakeBody.innerHTML = '';
  els.tableEmpty.classList.toggle('hidden', list.length > 0);

  for (const q of list) {
    const tr = document.createElement('tr');
    tr.dataset.id = q.id;
    if (q.id === selectedId) tr.classList.add('selected');
    const tagCls = q.source === 'usgs' ? 'tag-usgs' : 'tag-emsc';
    tr.innerHTML =
      `<td title="${fmtLocal(q.time)}">${fmtLocal(q.time)}</td>` +
      `<td class="place-cell" title="${esc(q.place)}">${esc(q.place)}</td>` +
      `<td>${esc(q.country)}</td>` +
      `<td><span class="mag-badge ${magClass(q.mag)}">${num(q.mag)}</span></td>` +
      `<td>${num(q.depth, 0)}</td>` +
      `<td class="coords">${num(q.lat, 3)}, ${num(q.lon, 3)}</td>` +
      `<td><span class="tag ${tagCls}">${q.sourceLabel}</span></td>`;
    tr.addEventListener('click', () => selectQuake(q.id));
    els.quakeBody.appendChild(tr);
  }
}

/* ---------- اختيار زلزال ---------- */
function selectQuake(id) {
  const q = quakes.find((x) => x.id === id);
  if (!q) return;
  selectedId = id;
  document.querySelectorAll('#quakeBody tr').forEach((tr) => tr.classList.toggle('selected', tr.dataset.id === id));
  renderDetail(q);
}

function renderDetail(q) {
  const sev = sevInfo(q.mag);
  const reg = REGIONS[els.region.value];
  const isRegion = reg.bbox && q.lat >= reg.bbox.minlat && q.lat <= reg.bbox.maxlat && q.lon >= reg.bbox.minlon && q.lon <= reg.bbox.maxlon;

  els.detailBox.innerHTML = `
    <div class="detail-head">
      <div>
        <div class="place">${esc(q.place)}</div>
        <div style="color:var(--muted);font-size:12px;margin-top:4px">
          ${isRegion ? '📍 داخل المنطقة المحددة: ' + reg.name : '🌐 منطقة أخرى'}
          ${q.sourceLabel === 'EMSC' ? ' • ' + esc(q.country) : ''}
        </div>
      </div>
      <div class="mag-badge ${magClass(q.mag)}">${num(q.mag)}<div style="font-size:11px;font-weight:600;opacity:.85">${esc(q.magType)}</div></div>
    </div>

    <div class="detail-item">
      <div class="label">الخطورة</div>
      <div class="severity ${sev.cls}">${sev.txt}</div>
      <div class="sev-line"><div class="sev-fill" style="width:${sev.pct}%;background:var(--${sev.cls === 'sev-4' ? 'danger' : sev.cls === 'sev-3' ? 'danger' : sev.cls === 'sev-2' ? 'warning' : 'success'})"></div></div>
    </div>

    <div class="detail-meta-grid">
      <div class="meta-box"><div class="label">التوقيت (المحلي)</div><div class="value">${fmtLocal(q.time)}</div></div>
      <div class="meta-box"><div class="label">التوقيت (UTC)</div><div class="value" dir="ltr">${fmtUTC(q.time)}</div></div>
      <div class="meta-box"><div class="label">العمق</div><div class="value">${num(q.depth, 0)} كم</div></div>
      <div class="meta-box"><div class="label">الدولة / المنطقة</div><div class="value">${esc(q.country)}</div></div>
      <div class="meta-box"><div class="label">خط العرض</div><div class="value coords">${num(q.lat, 4)}</div></div>
      <div class="meta-box"><div class="label">خط الطول</div><div class="value coords">${num(q.lon, 4)}</div></div>
    </div>

    <div class="detail-item" style="margin-top:14px">
      <div class="label">معلومات إضافية</div>
      <div class="value" style="font-size:14px">${extraInfo(q)}</div>
    </div>

    <div class="detail-actions">
      <button class="btn" onclick="openModal('${q.id}')">🔍 فتح التفاصيل الكاملة</button>
      <a class="btn" href="${esc(q.url)}" target="_blank" rel="noopener">🔗 صفحة المصدر الرسمية</a>
    </div>
  `;
}

function extraInfo(q) {
  if (q.source === 'usgs') {
    const bits = [];
    if (q.status) bits.push('الحالة: ' + q.status);
    if (q.tsunami !== null && q.tsunami !== undefined) bits.push('تحذير تسونامي: ' + (q.tsunami ? 'نعم' : 'لا'));
    if (q.alert) bits.push('تنبيه: ' + q.alert.toUpperCase());
    if (q.felt) bits.push('أبلغ عن الشعور به: ' + q.felt + ' شخص');
    if (q.nst) bits.push('محطات رصد: ' + q.nst);
    if (q.rms) bits.push('RMS: ' + num(q.rms, 2));
    if (q.gap) bits.push('الفجوة الزاوية: ' + num(q.gap, 1) + '°');
    if (q.sig) bits.push('مؤشر الأهمية: ' + q.sig);
    return bits.length ? bits.join(' • ') : 'لا توجد بيانات إضافية متاحة.';
  }
  return 'حدث مسجّل من شبكة EMSC الأوروبية المتوسطية (يشمل الشرق الأوسط).';
}

/* ---------- نافذة التفاصيل الكاملة ---------- */
function openModal(id) {
  const q = quakes.find((x) => x.id === id);
  if (!q) return;
  const sev = sevInfo(q.mag);
  els.modalCard.innerHTML = `
    <button class="modal-close" onclick="closeModal()">✕</button>
    <div class="detail-head">
      <div>
        <div class="place">${esc(q.place)}</div>
        <div class="label" style="margin-top:4px">المصدر: ${q.sourceLabel}</div>
      </div>
      <div class="mag-badge ${magClass(q.mag)}">${num(q.mag)}<div style="font-size:11px;font-weight:600;opacity:.85">${esc(q.magType)}</div></div>
    </div>
    <div class="severity ${sev.cls}" style="font-size:14px">${sev.txt}</div>
    <div class="sev-line"><div class="sev-fill" style="width:${sev.pct}%;background:var(--warning)"></div></div>
    <div class="grid-2" style="margin-top:14px">
      <div class="meta-box"><div class="label">التوقيت المحلي</div><div class="value">${fmtLocal(q.time)}</div></div>
      <div class="meta-box"><div class="label">التوقيت العالمي</div><div class="value" dir="ltr">${fmtUTC(q.time)}</div></div>
      <div class="meta-box"><div class="label">العمق</div><div class="value">${num(q.depth, 0)} كم</div></div>
      <div class="meta-box"><div class="label">الدولة / المنطقة</div><div class="value">${esc(q.country)}</div></div>
      <div class="meta-box"><div class="label">خط العرض</div><div class="value coords">${num(q.lat, 4)}</div></div>
      <div class="meta-box"><div class="label">خط الطول</div><div class="value coords">${num(q.lon, 4)}</div></div>
      <div class="meta-box"><div class="label">المسافة من السطح</div><div class="value">${num(q.depth, 0)} كم</div></div>
      <div class="meta-box"><div class="label">نوع المقدار</div><div class="value">${esc(q.magType)}</div></div>
    </div>
    <div class="detail-item" style="margin-top:14px">
      <div class="label">ملخص</div>
      <div class="value" style="font-size:14px;line-height:1.7">
        زلزال بقوة <b>${num(q.mag)}</b> درجة (${esc(q.magType)}) حدث في <b>${esc(q.place)}</b> بتاريخ
        <b>${fmtLocal(q.time)}</b> بتوقيتك المحلي. عمقه ${num(q.depth, 0)} كم تحت سطح الأرض.
        ${extraInfo(q)}
      </div>
    </div>
    <div class="detail-actions" style="margin-top:16px">
      <a class="btn" href="${esc(q.url)}" target="_blank" rel="noopener">فتح صفحة المصدر الرسمية</a>
      <button class="btn" onclick="closeModal()">إغلاق</button>
    </div>
  `;
  els.modal.classList.remove('hidden');
}
function closeModal() { els.modal.classList.add('hidden'); }

/* ---------- الساعة ---------- */
function tickClock() {
  els.clock.textContent = new Date().toLocaleTimeString('en-GB');
}
setInterval(tickClock, 1000);
tickClock();

/* ---------- الأحداث ---------- */
els.refreshBtn.addEventListener('click', loadData);

els.autoBtn.addEventListener('click', () => {
  autoRefresh = !autoRefresh;
  els.autoBtn.classList.toggle('active', autoRefresh);
  if (autoRefresh) startAuto(); else stopAuto();
});

els.source.addEventListener('change', loadData);
els.region.addEventListener('change', loadData);
els.timeframe.addEventListener('change', loadData);
els.minmag.addEventListener('change', loadData);
els.searchInput.addEventListener('input', renderTable);
els.modal.addEventListener('click', (e) => { if (e.target === els.modal) closeModal(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });

function startAuto() {
  stopAuto();
  refreshTimer = setInterval(loadData, REFRESH_MS);
}
function stopAuto() {
  if (refreshTimer) { clearInterval(refreshTimer); refreshTimer = null; }
}

/* ---------- تشغيل ---------- */
startAuto();
loadData();
