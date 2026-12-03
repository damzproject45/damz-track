// ================= KONFIGURASI SUPABASE =================
const SUPABASE_URL = 'https://bwisdglenlxnudinzxdh.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_VLqk0biqmhQTu7TmADVDsQ_MBJ4F3ut';
const supabaseClient = supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

// ================= ELEMEN LAYAR & SPLASH (10 DETIK) =====
const splashScreen = document.getElementById('splash-screen');
const welcomeScreen = document.getElementById('welcome-screen');
const menuScreen = document.getElementById('menu-screen');
const loaderFill = document.getElementById('loader-fill');
const loaderPercent = document.getElementById('loader-percent');
const loaderStatusText = document.getElementById('loader-status-text');

let splashDone = false;
let currentGoogleUser = null;

function finishSplashAndRoute() {
  if (!splashDone) return;
  splashScreen.classList.add('fade-out');

  if (currentGoogleUser) {
    const meta = currentGoogleUser.user_metadata || {};
    const defaultName = (meta.full_name || meta.name || currentGoogleUser.email || 'User').split(' ')[0];
    document.getElementById('google-user-label').innerHTML = `<i class="ri-user-check-line"></i> ${currentGoogleUser.email}`;
    if (!document.getElementById('create-name-input').value) {
      document.getElementById('create-name-input').value = defaultName;
    }
    if (!document.getElementById('join-name-input').value) {
      document.getElementById('join-name-input').value = defaultName;
    }
    welcomeScreen.classList.add('hidden');
    menuScreen.classList.remove('hidden');
  } else {
    menuScreen.classList.add('hidden');
    welcomeScreen.classList.remove('hidden');
  }
}

window.addEventListener('load', () => {
  let currentProgress = 0;
  const loadingTimer = setInterval(() => {
    currentProgress += 1;
    if (currentProgress > 100) currentProgress = 100;

    loaderFill.style.width = `${currentProgress}%`;
    loaderPercent.textContent = `${currentProgress}%`;

    if (currentProgress < 30) {
      loaderStatusText.textContent = 'MENGHUBUNGKAN SATELIT...';
    } else if (currentProgress < 65) {
      loaderStatusText.textContent = 'MENYIAPKAN RADAR GPS...';
    } else if (currentProgress < 95) {
      loaderStatusText.textContent = 'MENYINKRONKAN AKUN...';
    } else {
      loaderStatusText.textContent = 'SIAP DIGUNAKAN!';
    }

    if (currentProgress >= 100) {
      clearInterval(loadingTimer);
      splashDone = true;
      setTimeout(finishSplashAndRoute, 250);
    }
  }, 100);
});

// ================= LOGIN GOOGLE SUPABASE ===============
async function initGoogleAuth() {
  const { data } = await supabaseClient.auth.getSession();
  currentGoogleUser = data?.session?.user || null;
  if (splashDone) finishSplashAndRoute();

  supabaseClient.auth.onAuthStateChange((_event, session) => {
    currentGoogleUser = session?.user || null;
    if (splashDone) finishSplashAndRoute();
  });
}
initGoogleAuth();

document.getElementById('google-login-btn').addEventListener('click', async () => {
  const { error } = await supabaseClient.auth.signInWithOAuth({
    provider: 'google',
    options: { redirectTo: window.location.origin + window.location.pathname }
  });
  if (error) {
    alert('Gagal login Google: ' + error.message);
  }
});

document.getElementById('logout-google-btn').addEventListener('click', async () => {
  if (watchId !== null) navigator.geolocation.clearWatch(watchId);
  await supabaseClient.auth.signOut();
  currentGoogleUser = null;
  menuScreen.classList.add('hidden');
  welcomeScreen.classList.remove('hidden');
});

// ================= TAB BUAT ROOM & JOIN ROOM ===========
const tabCreate = document.getElementById('tab-create-room');
const tabJoin = document.getElementById('tab-join-room');
const createPanel = document.getElementById('create-room-panel');
const joinPanel = document.getElementById('join-room-panel');

tabCreate.addEventListener('click', () => {
  tabCreate.classList.add('active');
  tabJoin.classList.remove('active');
  createPanel.classList.remove('hidden');
  joinPanel.classList.add('hidden');
});

tabJoin.addEventListener('click', () => {
  tabJoin.classList.add('active');
  tabCreate.classList.remove('active');
  joinPanel.classList.remove('hidden');
  createPanel.classList.add('hidden');
});

// ================= INISIALISASI PETA (GOOGLE MAPS) =======
const googleStreets = L.tileLayer('https://{s}.google.com/vt/lyrs=m&x={x}&y={y}&z={z}', {
  maxZoom: 20,
  subdomains: ['mt0', 'mt1', 'mt2', 'mt3'],
  attribution: '&copy; Google Maps'
});

const googleHybrid = L.tileLayer('https://{s}.google.com/vt/lyrs=y&x={x}&y={y}&z={z}', {
  maxZoom: 20,
  subdomains: ['mt0', 'mt1', 'mt2', 'mt3'],
  attribution: '&copy; Google Maps'
});

const map = L.map('map', { zoomControl: false, layers: [googleStreets] }).setView([-6.200000, 106.816666], 15);

let isHybrid = false;
document.getElementById('toggle-map-btn').addEventListener('click', () => {
  if (isHybrid) {
    map.removeLayer(googleHybrid);
    map.addLayer(googleStreets);
  } else {
    map.removeLayer(googleStreets);
    map.addLayer(googleHybrid);
  }
  isHybrid = !isHybrid;
});

// ================= STATE APLIKASI ========================
let myUserId = localStorage.getItem('damz_track_uid') || 'uid_' + Math.random().toString(36).substring(2, 9);
localStorage.setItem('damz_track_uid', myUserId);

let myName = '';
let currentRoomName = '';
let currentRoom = '';
let selectedColor = '#00f0ff';
let myCoords = null;
let watchId = null;
let markers = {};
let accuracyCircle = null;
let zoneCircles = {};
let activeZones = [];
let insideZoneState = {};
let batteryLevel = 100;
let isCharging = false;
let isMySOS = false;
let sosLine = null;
let roomChannel = null;

document.querySelectorAll('.c-dot').forEach(dot => {
  dot.addEventListener('click', () => {
    document.querySelectorAll('.c-dot').forEach(d => d.classList.remove('active'));
    dot.classList.add('active');
    selectedColor = dot.dataset.color;
  });
});

if ('getBattery' in navigator) {
  navigator.getBattery().then(bat => {
    const updateBat = () => {
      batteryLevel = Math.round(bat.level * 100);
      isCharging = bat.charging;
    };
    updateBat();
    bat.addEventListener('levelchange', updateBat);
    bat.addEventListener('chargingchange', updateBat);
  });
}

// ================= MASUK KE ROOM (BUAT / JOIN) ===========
async function enterRadarRoom(nameVal, roomCodeVal, roomNameVal) {
  if (!nameVal || !roomCodeVal) {
    alert('Lengkapi Nama Kamu dan Kode Room dulu!');
    return;
  }

  if (!('geolocation' in navigator)) {
    alert('Perangkat ini tidak mendukung GPS.');
    return;
  }

  if (currentGoogleUser?.id) {
    myUserId = currentGoogleUser.id;
  }

  if ('Notification' in window && Notification.permission === 'default') {
    try {
      await Notification.requestPermission();
    } catch (e) {}
  }

  playNotificationChime();
  myName = nameVal;
  currentRoom = roomCodeVal.toUpperCase();
  currentRoomName = roomNameVal || currentRoom;

  document.getElementById('room-display').textContent = `${currentRoomName} (${currentRoom})`;
  menuScreen.classList.add('hidden');

  startGPSTracking();
  subscribeRealtime();
}

// Submit Buat Room (Nama Kamu + Nama Room + Kode Room)
document.getElementById('submit-create-room-btn').addEventListener('click', async () => {
  const nameVal = document.getElementById('create-name-input').value.trim();
  const roomNameVal = document.getElementById('create-room-name-input').value.trim();
  const roomCodeVal = document.getElementById('create-room-code-input').value.trim().toUpperCase();

  if (!nameVal || !roomNameVal || !roomCodeVal) {
    alert('Isi Nama Kamu, Nama Room, dan Kode Room terlebih dahulu!');
    return;
  }

  await supabaseClient.from('rooms').upsert({
    room_code: roomCodeVal,
    room_name: roomNameVal,
    created_by_uid: currentGoogleUser?.id || myUserId,
    created_by_name: nameVal
  });

  await enterRadarRoom(nameVal, roomCodeVal, roomNameVal);
});

// Submit Join Room (Nama Kamu + Kode Room Teman)
document.getElementById('submit-join-room-btn').addEventListener('click', async () => {
  const nameVal = document.getElementById('join-name-input').value.trim();
  const roomCodeVal = document.getElementById('join-room-code-input').value.trim().toUpperCase();

  if (!nameVal || !roomCodeVal) {
    alert('Isi Nama Kamu dan Kode Room dari teman terlebih dahulu!');
    return;
  }

  const { data: roomInfo } = await supabaseClient
    .from('rooms')
    .select('room_name')
    .eq('room_code', roomCodeVal)
    .maybeSingle();

  await enterRadarRoom(nameVal, roomCodeVal, roomInfo?.room_name || roomCodeVal);
});

document.getElementById('copy-room-btn').addEventListener('click', () => {
  navigator.clipboard.writeText(currentRoom);
  triggerNotification('Kode Room Disalin', `Bagikan kode "${currentRoom}" ke temanmu agar bisa Join Room.`, false);
});

document.getElementById('recenter-btn').addEventListener('click', () => {
  if (!myCoords) {
    triggerNotification('Mencari GPS...', 'Tunggu sebentar hingga titik lokasi ditemukan.', false);
    return;
  }

  map.flyTo([myCoords.lat, myCoords.lng], 18);

  updateCustomMarker({
    user_id: myUserId,
    display_name: myName,
    avatar_color: selectedColor,
    latitude: myCoords.lat,
    longitude: myCoords.lng,
    speed: 0,
    battery_level: batteryLevel,
    is_charging: isCharging,
    is_sos: isMySOS,
    updated_at: new Date().toISOString()
  });

  if (markers[myUserId]) markers[myUserId].openPopup();
});

// ================= PELACAKAN GPS & AUTO-ARRIVAL ==========
function startGPSTracking() {
  if (watchId !== null) navigator.geolocation.clearWatch(watchId);

  watchId = navigator.geolocation.watchPosition(
    async (pos) => {
      const { latitude, longitude, speed, accuracy } = pos.coords;
      myCoords = { lat: latitude, lng: longitude };
      
      const speedKmh = speed ? Math.round(speed * 3.6) : 0;
      document.getElementById('gps-status').textContent = `Akurasi: ±${Math.round(accuracy)}m`;

      if (accuracyCircle) {
        accuracyCircle.setLatLng([latitude, longitude]);
        accuracyCircle.setRadius(accuracy);
      } else {
        accuracyCircle = L.circle([latitude, longitude], {
          color: selectedColor,
          fillColor: selectedColor,
          fillOpacity: 0.12,
          weight: 1,
          radius: accuracy
        }).addTo(map);
      }

      updateCustomMarker({
        user_id: myUserId,
        display_name: myName,
        avatar_color: selectedColor,
        latitude,
        longitude,
        speed: speedKmh,
        battery_level: batteryLevel,
        is_charging: isCharging,
        is_sos: isMySOS,
        updated_at: new Date().toISOString()
      });

      checkGeofenceStatus(latitude, longitude);

      await supabaseClient.from('user_locations').upsert({
        user_id: myUserId,
        display_name: myName,
        avatar_color: selectedColor,
        room_code: currentRoom,
        room_name: currentRoomName,
        latitude,
        longitude,
        speed: speedKmh,
        battery_level: batteryLevel,
        is_charging: isCharging,
        is_sos: isMySOS,
        updated_at: new Date().toISOString()
      });
    },
    (err) => {
      document.getElementById('gps-status').textContent = 'GPS Error!';
      console.warn(err.message);
    },
    { enableHighAccuracy: true, maximumAge: 4000, timeout: 10000 }
  );
}

// ================= REALTIME SYNC =========================
async function subscribeRealtime() {
  await refreshRoomData();
  await refreshZones();

  if (roomChannel) {
    await supabaseClient.removeChannel(roomChannel);
  }

  roomChannel = supabaseClient
    .channel(`damz-track-${currentRoom}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'user_locations', filter: `room_code=eq.${currentRoom}` }, refreshRoomData)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'room_zones', filter: `room_code=eq.${currentRoom}` }, refreshZones)
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'room_pings', filter: `room_code=eq.${currentRoom}` }, payload => {
      const ping = payload.new;
      if (ping.sender_id !== myUserId) {
        triggerNotification(ping.sender_name, ping.message, true);
      }
    })
    .subscribe();
}

async function refreshRoomData() {
  const { data: users } = await supabaseClient
    .from('user_locations')
    .select('*')
    .eq('room_code', currentRoom);

  if (!users) return;

  users.forEach(u => updateCustomMarker(u));
  renderTelemetryCards(users);
  handleIncomingSOS(users);
}

// ================= GEOFENCING (AUTO SAMPAI LOKASI) =======
const zoneModal = document.getElementById('zone-modal');

document.getElementById('add-zone-btn').addEventListener('click', () => {
  if (!myCoords) {
    alert('Tunggu sebentar sampai titik GPS kamu ditemukan.');
    return;
  }
  zoneModal.classList.remove('hidden');
});

document.querySelectorAll('.preset-tag').forEach(tag => {
  tag.addEventListener('click', () => {
    document.getElementById('zone-name-input').value = tag.dataset.zname;
  });
});

document.getElementById('cancel-zone-btn').addEventListener('click', () => {
  zoneModal.classList.add('hidden');
});

document.getElementById('save-zone-btn').addEventListener('click', async () => {
  const zName = document.getElementById('zone-name-input').value.trim();
  const zRadius = parseInt(document.getElementById('zone-radius-input').value) || 100;

  if (!zName) {
    alert('Pilih atau ketik nama tempat dulu (misal: Rumah).');
    return;
  }

  await supabaseClient.from('room_zones').insert({
    room_code: currentRoom,
    zone_name: zName,
    latitude: myCoords.lat,
    longitude: myCoords.lng,
    radius_meters: zRadius,
    created_by: myName
  });

  document.getElementById('zone-name-input').value = '';
  zoneModal.classList.add('hidden');
  triggerNotification('Lokasi Disimpan', `Notifikasi otomatis aktif untuk "${zName}" (${zRadius}m).`, false);
});

async function refreshZones() {
  const { data: zones } = await supabaseClient
    .from('room_zones')
    .select('*')
    .eq('room_code', currentRoom);

  if (!zones) return;
  activeZones = zones;
  document.getElementById('zone-count').textContent = zones.length;

  zones.forEach(z => {
    if (!zoneCircles[z.id]) {
      const circle = L.circle([z.latitude, z.longitude], {
        color: '#10b981',
        fillColor: '#10b981',
        fillOpacity: 0.14,
        radius: z.radius_meters
      }).addTo(map);
      circle.bindPopup(`📍 <b>Zona: ${z.zone_name}</b><br>Radius: ${z.radius_meters}m`);
      zoneCircles[z.id] = circle;
    }
  });
}

function checkGeofenceStatus(lat, lng) {
  activeZones.forEach(zone => {
    const distMeters = getRawDistanceMeters({ lat, lng }, { lat: zone.latitude, lng: zone.longitude });
    const isNowInside = distMeters <= zone.radius_meters;
    const wasInside = insideZoneState[zone.id];

    if (wasInside !== undefined && wasInside !== isNowInside) {
      const autoMsg = isNowInside
        ? `📍 ${myName} sudah sampai di ${zone.zone_name}!`
        : `🚶 ${myName} baru saja berangkat dari ${zone.zone_name}.`;

      sendBroadcastMessage(autoMsg, false);
    }
    insideZoneState[zone.id] = isNowInside;
  });
}

// ================= KIRIM PESAN BEBAS & QUICK PING ========
async function sendBroadcastMessage(text, showLocalToast = true) {
  if (!currentRoom || !text.trim()) return;

  await supabaseClient.from('room_pings').insert({
    room_code: currentRoom,
    sender_id: myUserId,
    sender_name: myName,
    message: text.trim()
  });

  if (showLocalToast) {
    triggerNotification('Terkirim ke HP Dia', text.trim(), false);
  }
}

document.getElementById('custom-msg-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = document.getElementById('custom-msg-input');
  const msg = input.value.trim();
  if (!msg) return;

  input.value = '';
  await sendBroadcastMessage(msg, true);
});

document.querySelectorAll('.ping-chip[data-msg]').forEach(btn => {
  btn.addEventListener('click', async () => {
    await sendBroadcastMessage(btn.dataset.msg, true);
  });
});

// ================= SISTEM NOTIFIKASI HP & IN-APP =========
function triggerNotification(sender, text, isIncoming) {
  const toast = document.getElementById('ping-toast');
  document.getElementById('ping-sender').textContent = sender;
  document.getElementById('ping-text').textContent = text;
  toast.classList.add('show');
  setTimeout(() => toast.classList.remove('show'), 4500);

  if (!isIncoming) return;

  if (navigator.vibrate) navigator.vibrate([180, 80, 180]);
  playNotificationChime();

  if ('Notification' in window && Notification.permission === 'granted') {
    try {
      new Notification(`DAMZ TRACK • ${sender}`, {
        body: text,
        tag: 'damz-track-msg'
      });
    } catch (e) {}
  }
}

function playNotificationChime() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(587.33, ctx.currentTime);
    osc.frequency.setValueAtTime(880, ctx.currentTime + 0.12);
    gain.gain.setValueAtTime(0.12, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.45);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.45);
  } catch (e) {}
}

// ================= SOS EMERGENCY =========================
const sosBtn = document.getElementById('sos-trigger-btn');

sosBtn.addEventListener('click', async () => {
  isMySOS = !isMySOS;
  sosBtn.classList.toggle('active-sos', isMySOS);
  sosBtn.textContent = isMySOS ? '🛑 STOP SOS' : '🚨 SOS';

  if (myCoords) {
    await supabaseClient.from('user_locations').update({ is_sos: isMySOS }).eq('user_id', myUserId);
  }

  if (isMySOS) {
    await sendBroadcastMessage(`🚨 DARURAT SOS dari ${myName}! Segera cek lokasi!`, false);
    triggerNotification('SOS AKTIF', 'Sinyal darurat dipancarkan ke grup!', false);
  }
});

function handleIncomingSOS(users) {
  const sosUser = users.find(u => u.is_sos && u.user_id !== myUserId);
  const banner = document.getElementById('sos-banner');

  if (sosUser) {
    document.getElementById('sos-sender-title').textContent = `🚨 DARURAT SOS: ${sosUser.display_name.toUpperCase()}`;
    document.getElementById('sos-sender-desc').textContent = `Jarak: ${formatDistance(myCoords, { lat: sosUser.latitude, lng: sosUser.longitude })} • Tap Lacak!`;
    banner.classList.remove('hidden');

    if (sosLine) map.removeLayer(sosLine);
    if (myCoords) {
      sosLine = L.polyline([[myCoords.lat, myCoords.lng], [sosUser.latitude, sosUser.longitude]], {
        color: '#ff2a6d',
        weight: 4,
        dashArray: '8, 8'
      }).addTo(map);
    }

    document.getElementById('dismiss-sos-btn').onclick = () => {
      map.flyTo([sosUser.latitude, sosUser.longitude], 18);
      if (markers[sosUser.user_id]) markers[sosUser.user_id].openPopup();
    };
  } else {
    banner.classList.add('hidden');
    if (sosLine) {
      map.removeLayer(sosLine);
      sosLine = null;
    }
  }
}

// ================= CUSTOM PIN & TELEMETRI ================
function updateCustomMarker(user) {
  const { user_id, display_name, avatar_color, latitude, longitude, speed, battery_level, is_charging, is_sos, updated_at } = user;
  const initial = display_name.charAt(0).toUpperCase();
  const timeStr = new Date(updated_at).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
  const batText = `${is_charging ? '⚡' : '🔋'}${battery_level}%`;
  const pinColor = is_sos ? '#ff2a6d' : avatar_color;

  const customIcon = L.divIcon({
    className: 'custom-pin-wrapper',
    html: `
      <div class="custom-avatar-pin" style="--pin-color: ${pinColor}">
        <div class="pin-pulse-ring" style="background: ${pinColor}"></div>
        <div class="pin-core ${is_sos ? 'sos-active' : ''}">${is_sos ? 'SOS' : initial}</div>
        <div class="pin-label-badge">${display_name} • ${batText}</div>
      </div>
    `,
    iconSize: [60, 65],
    iconAnchor: [30, 22]
  });

  const popupInfo = `
    <div style="color:#0f172a; font-family:sans-serif; min-width:135px;">
      <b>${display_name}</b> ${is_sos ? '🚨 <b>SOS</b>' : ''}<br>
      🚀 Kecepatan: <b>${speed} km/j</b><br>
      ${batText} • 🕒 ${timeStr}
    </div>
  `;

  if (markers[user_id]) {
    markers[user_id].setLatLng([latitude, longitude]);
    markers[user_id].setIcon(customIcon);
    markers[user_id].setPopupContent(popupInfo);
  } else {
    const marker = L.marker([latitude, longitude], { icon: customIcon }).addTo(map);
    marker.bindPopup(popupInfo);
    markers[user_id] = marker;

    if (user_id === myUserId) map.setView([latitude, longitude], 16);
  }
}

function renderTelemetryCards(users) {
  document.getElementById('member-count').textContent = users.length;
  const container = document.getElementById('member-cards');
  container.innerHTML = '';

  users.forEach(u => {
    const isMe = u.user_id === myUserId;
    const distanceStr = isMe ? 'Posisi Kamu' : formatDistance(myCoords, { lat: u.latitude, lng: u.longitude });
    const activity = u.is_sos ? '🚨 DARURAT SOS' : (u.speed > 15 ? `🛵 ${u.speed} km/j` : (u.speed > 2 ? `🚶 Jalan (${u.speed} km/j)` : '📍 Diam / Santai'));
    const batClass = u.battery_level <= 20 ? 't-battery low' : 't-battery';

    const card = document.createElement('div');
    card.className = `t-card ${u.is_sos ? 'sos-card' : ''}`;
    card.innerHTML = `
      <div class="t-card-top">
        <div class="t-name">
          <span class="t-dot" style="background:${u.avatar_color}; box-shadow:0 0 8px ${u.avatar_color}"></span>
          <span>${u.display_name}</span>
        </div>
        <span class="${batClass}">${u.is_charging ? '⚡' : '🔋'}${u.battery_level}%</span>
      </div>
      <div class="t-stats">
        <span>${activity}</span>
        <span class="t-distance">${distanceStr}</span>
      </div>
    `;

    card.addEventListener('click', () => {
      map.flyTo([u.latitude, u.longitude], 17);
      if (markers[u.user_id]) markers[u.user_id].openPopup();
    });

    container.appendChild(card);
  });
}

function getRawDistanceMeters(c1, c2) {
  if (!c1 || !c2) return 0;
  const R = 6371e3;
  const φ1 = c1.lat * Math.PI / 180;
  const φ2 = c2.lat * Math.PI / 180;
  const Δφ = (c2.lat - c1.lat) * Math.PI / 180;
  const Δλ = (c2.lng - c1.lng) * Math.PI / 180;

  const a = Math.sin(Δφ / 2) * Math.sin(Δφ / 2) +
            Math.cos(φ1) * Math.cos(φ2) *
            Math.sin(Δλ / 2) * Math.sin(Δλ / 2);
  return R * (2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

function formatDistance(c1, c2) {
  if (!c1 || !c2) return 'Menghitung...';
  const d = getRawDistanceMeters(c1, c2);
  return d < 1000 ? `${Math.round(d)} m` : `${(d / 1000).toFixed(2)} km`;
}

// Keluar dari room aktif ke Menu Utama
document.getElementById('stop-btn').addEventListener('click', async () => {
  if (watchId !== null) {
    navigator.geolocation.clearWatch(watchId);
    watchId = null;
  }
  await supabaseClient.from('user_locations').delete().eq('user_id', myUserId);
  currentRoom = '';
  menuScreen.classList.remove('hidden');
});