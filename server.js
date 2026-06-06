/**
 * CATM GPS Tracker Server
 * ========================
 * استقبال بيانات GPS من أجهزة التتبع وتخزينها
 * يدعم: HTTP Webhook, Traccar API, بروتوكولات مخصصة
 *
 * Deploy: Render.com / Railway.app (مجاني)
 */

const express = require('express');
const cors    = require('cors');
const crypto  = require('crypto');

const app  = express();
const PORT = process.env.PORT || 3000;

// ─── مفتاح API (غيّره بعد النشر) ───
const API_KEY = process.env.API_KEY || 'catm-gps-2025-secret';

// ─── تخزين المواقع في الذاكرة (سريع، يكفي لـ 50 عامل) ───
// عند إعادة تشغيل السيرفر تُمسح — يمكن إضافة قاعدة بيانات لاحقاً
let locations = {};   // { deviceId: { lat, lng, acc, speed, heading, battery, time, timestamp, name, workerId } }
let eventLog  = [];   // آخر 500 حدث

// ─── Middleware ───
app.use(cors({ origin: '*' }));
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));

// ─── دالة تسجيل الأحداث ───
function logEvent(type, deviceId, data) {
  const entry = { type, deviceId, data, time: new Date().toISOString() };
  eventLog.unshift(entry);
  if (eventLog.length > 500) eventLog.pop();
  console.log(`[${entry.time}] ${type} | Device: ${deviceId} | ${JSON.stringify(data).slice(0,120)}`);
}

// ─── التحقق من مفتاح API ───
function checkApiKey(req, res, next) {
  const key = req.headers['x-api-key'] || req.query.apikey || req.query.api_key;
  if (key !== API_KEY) {
    return res.status(401).json({ error: 'Invalid API key' });
  }
  next();
}

// ════════════════════════════════════════════════════
//  ENDPOINT 1: استقبال موقع من جهاز GPS (Webhook)
//  POST /api/location
//  Header: x-api-key: YOUR_KEY
//  Body: { deviceId, lat, lng, acc?, speed?, heading?, battery?, name?, workerId? }
// ════════════════════════════════════════════════════
app.post('/api/location', checkApiKey, (req, res) => {
  const { deviceId, lat, lng, acc, speed, heading, battery, name, workerId, timestamp } = req.body;

  if (!deviceId || lat == null || lng == null) {
    return res.status(400).json({ error: 'deviceId, lat, lng are required' });
  }

  const loc = {
    lat:       parseFloat(lat),
    lng:       parseFloat(lng),
    acc:       acc       ? Math.round(parseFloat(acc)) : null,
    speed:     speed     ? parseFloat(speed).toFixed(1) : null,   // km/h
    heading:   heading   ? parseInt(heading) : null,
    battery:   battery   ? parseInt(battery) : null,              // %
    name:      name      || deviceId,
    workerId:  workerId  || null,
    time:      new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }),
    timestamp: timestamp || Date.now(),
    ip:        req.ip
  };

  locations[deviceId] = loc;
  logEvent('LOCATION_UPDATE', deviceId, { lat: loc.lat, lng: loc.lng, name: loc.name });

  res.json({ ok: true, deviceId, received: loc.time });
});

// ════════════════════════════════════════════════════
//  ENDPOINT 2: بروتوكول Traccar (OSMAND compatible)
//  GET /api/osmand?id=DEVICE&lat=X&lon=Y&speed=Z&hdop=A&batt=B&apikey=KEY
//  كثير من أجهزة GPS تدعم هذا البروتوكول مباشرة
// ════════════════════════════════════════════════════
app.get('/api/osmand', (req, res) => {
  const { id, lat, lon, lng, speed, hdop, batt, name, apikey, api_key } = req.query;
  const key = apikey || api_key;
  if (key !== API_KEY) return res.status(401).send('Invalid API key');

  const deviceId = id || 'unknown';
  const _lng = lon || lng;

  if (!lat || !_lng) return res.status(400).send('lat/lon required');

  const loc = {
    lat:       parseFloat(lat),
    lng:       parseFloat(_lng),
    acc:       hdop ? Math.round(parseFloat(hdop) * 5) : null,
    speed:     speed ? (parseFloat(speed) * 3.6).toFixed(1) : null,
    battery:   batt  ? parseInt(batt) : null,
    name:      name  || deviceId,
    workerId:  null,
    time:      new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }),
    timestamp: Date.now(),
    ip:        req.ip
  };

  locations[deviceId] = loc;
  logEvent('OSMAND_UPDATE', deviceId, { lat: loc.lat, lng: loc.lng });

  res.send('OK'); // OsmAnd يتوقع "OK"
});

// ════════════════════════════════════════════════════
//  ENDPOINT 3: بروتوكول Traccar مخصص (POST JSON)
//  يدعمه Traccar, GPSGate, Wialon وغيرها
// ════════════════════════════════════════════════════
app.post('/api/traccar', (req, res) => {
  // Traccar يرسل: { deviceId, position: { lat, lon, speed, course, accuracy, attributes: { batteryLevel } } }
  const key = req.headers['x-api-key'] || req.query.apikey;
  if (key !== API_KEY) return res.status(401).json({ error: 'Unauthorized' });

  const body = req.body;
  // دعم صيغ مختلفة
  const deviceId = body.deviceId || body.id || body.imei || 'traccar-device';
  const pos = body.position || body;
  const lat = pos.lat || pos.latitude;
  const lng = pos.lon || pos.lng || pos.longitude;

  if (!lat || !lng) return res.status(400).json({ error: 'No position data' });

  locations[deviceId] = {
    lat:       parseFloat(lat),
    lng:       parseFloat(lng),
    acc:       pos.accuracy ? Math.round(pos.accuracy) : null,
    speed:     pos.speed    ? (pos.speed * 3.6).toFixed(1) : null,
    heading:   pos.course   || pos.heading || null,
    battery:   (pos.attributes && pos.attributes.batteryLevel) ? pos.attributes.batteryLevel : null,
    name:      body.name || deviceId,
    workerId:  body.workerId || null,
    time:      new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }),
    timestamp: Date.now()
  };

  logEvent('TRACCAR_UPDATE', deviceId, { lat, lng });
  res.json({ ok: true });
});

// ════════════════════════════════════════════════════
//  ENDPOINT 4: جلب جميع المواقع الحية (للتطبيق)
//  GET /api/locations
//  Header: x-api-key: YOUR_KEY
// ════════════════════════════════════════════════════
app.get('/api/locations', checkApiKey, (req, res) => {
  // حذف المواقع القديمة (أكثر من 30 دقيقة)
  const cutoff = Date.now() - 30 * 60 * 1000;
  const active = {};
  Object.entries(locations).forEach(([id, loc]) => {
    if ((loc.timestamp || 0) >= cutoff) active[id] = loc;
    else delete locations[id];
  });

  res.json({
    ok:        true,
    count:     Object.keys(active).length,
    locations: active,
    serverTime: new Date().toISOString()
  });
});

// ════════════════════════════════════════════════════
//  ENDPOINT 5: جلب موقع جهاز واحد
//  GET /api/location/:deviceId
// ════════════════════════════════════════════════════
app.get('/api/location/:deviceId', checkApiKey, (req, res) => {
  const loc = locations[req.params.deviceId];
  if (!loc) return res.status(404).json({ error: 'Device not found or no recent data' });
  res.json({ ok: true, deviceId: req.params.deviceId, location: loc });
});

// ════════════════════════════════════════════════════
//  ENDPOINT 6: ربط جهاز بعامل
//  POST /api/link
//  Body: { deviceId, workerId, workerName }
// ════════════════════════════════════════════════════
app.post('/api/link', checkApiKey, (req, res) => {
  const { deviceId, workerId, workerName } = req.body;
  if (!deviceId || !workerId) return res.status(400).json({ error: 'deviceId and workerId required' });

  if (locations[deviceId]) {
    locations[deviceId].workerId = workerId;
    locations[deviceId].name     = workerName || locations[deviceId].name;
  }

  logEvent('DEVICE_LINKED', deviceId, { workerId, workerName });
  res.json({ ok: true, message: `Device ${deviceId} linked to worker ${workerId}` });
});

// ════════════════════════════════════════════════════
//  ENDPOINT 7: حذف موقع جهاز
//  DELETE /api/location/:deviceId
// ════════════════════════════════════════════════════
app.delete('/api/location/:deviceId', checkApiKey, (req, res) => {
  delete locations[req.params.deviceId];
  res.json({ ok: true });
});

// ════════════════════════════════════════════════════
//  ENDPOINT 8: سجل الأحداث (للمراقبة)
//  GET /api/log
// ════════════════════════════════════════════════════
app.get('/api/log', checkApiKey, (req, res) => {
  res.json({ ok: true, count: eventLog.length, log: eventLog.slice(0, 100) });
});

// ════════════════════════════════════════════════════
//  ENDPOINT 9: صفحة الحالة (بدون مفتاح - للتحقق أن السيرفر يعمل)
//  GET /status
// ════════════════════════════════════════════════════
app.get('/status', (req, res) => {
  res.json({
    status:      'running',
    name:        'CATM GPS Tracker Server',
    version:     '1.0.0',
    devices:     Object.keys(locations).length,
    uptime:      Math.round(process.uptime()) + 's',
    memory:      Math.round(process.memoryUsage().heapUsed / 1024 / 1024) + ' MB',
    serverTime:  new Date().toISOString(),
    endpoints: {
      postLocation:  'POST /api/location',
      osmand:        'GET  /api/osmand?id=X&lat=Y&lon=Z&apikey=KEY',
      traccar:       'POST /api/traccar',
      getLocations:  'GET  /api/locations',
      linkDevice:    'POST /api/link',
      deleteDevice:  'DELETE /api/location/:id',
      log:           'GET  /api/log'
    }
  });
});

// ─── الصفحة الرئيسية ───
app.get('/', (req, res) => {
  res.send(`
<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head><meta charset="UTF-8"><title>CATM GPS Server</title>
<style>
  body{font-family:sans-serif;background:#0f2318;color:#fff;margin:0;padding:20px}
  .card{background:rgba(255,255,255,0.07);border:1px solid rgba(255,255,255,0.12);border-radius:14px;padding:20px;margin:12px 0}
  h1{color:#f4a261;font-size:24px} h2{color:#52b788;font-size:16px;margin-top:0}
  code{background:#1e5c38;padding:3px 8px;border-radius:5px;font-size:13px;display:block;margin:6px 0}
  .badge{background:#16a34a;color:#fff;padding:2px 10px;border-radius:20px;font-size:12px;font-weight:700}
  .active{color:#4ade80;font-size:28px;font-weight:900}
</style>
</head>
<body>
  <h1>🍇 CATM GPS Tracker Server</h1>
  <div class="card">
    <h2>📊 الحالة</h2>
    <span class="badge">✅ يعمل</span>
    <p>الأجهزة المتصلة: <span class="active">${Object.keys(locations).length}</span></p>
    <p>وقت التشغيل: ${Math.round(process.uptime())}s</p>
  </div>
  <div class="card">
    <h2>📡 نقاط الاتصال</h2>
    <code>POST /api/location — إرسال موقع</code>
    <code>GET  /api/osmand?id=X&lat=Y&lon=Z&apikey=KEY — بروتوكول OsmAnd</code>
    <code>GET  /api/locations — جلب جميع المواقع</code>
    <code>GET  /status — حالة السيرفر</code>
  </div>
  <div class="card">
    <h2>🔑 المصادقة</h2>
    <p>أضف الهيدر: <code>x-api-key: ${API_KEY}</code></p>
  </div>
</body>
</html>`);
});

// ─── تشغيل السيرفر ───
app.listen(PORT, () => {
  console.log(`\n🍇 CATM GPS Server running on port ${PORT}`);
  console.log(`🔑 API Key: ${API_KEY}`);
  console.log(`📡 Status: http://localhost:${PORT}/status\n`);
});
