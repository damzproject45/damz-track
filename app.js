const SUPABASE_URL = 'https://bwisdglenlxnudinzxdh.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_VLqk0biqmhQTu7TmADVDsQ_MBJ4F3ut';
const VAPID_PUBLIC_KEY = 'BKHdPZQWWNnX974pT0P1_xqWhNezX6vWPEGDM1N0D9puAwPhXSj0n_Clows7kSnOK12YJ5SF045z6bFb9a1e1U';

const STORAGE_ACTIVE_ROOM = 'damz_active_room_code';
const STORAGE_MY_ROOMS = 'damz_my_rooms_cache';

const supabaseClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
});

let currentUser = null;
let activeRoom = null;
let mapInstance = null;
let markers = {};
let gpsWatchId = null;
let syncPollTimer = null;
let realtimeChannel = null;
let modalMode = 'create';
let lastMyLocation = null;
let lastKnownCoordsByUser = {};
let currentBatteryPercent = null;
let pingToastTimer = null;

function showScreen(id) {
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
  document.getElementById(id).classList.add('active');
}

function getCachedRooms() {
  try {
    const raw = localStorage.getItem(STORAGE_MY_ROOMS);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveRoomToCache(room) {
  if (!room || !room.room_code) return;
  const current = getCachedRooms();
  const filtered = current.filter(r => r.room_code !== room.room_code);
  filtered.unshift({
    id: room.id || null,
    room_code: room.room_code,
    room_name: room.room_name || `Room ${room.room_code}`
  });
  localStorage.setItem(STORAGE_MY_ROOMS, JSON.stringify(filtered.slice(0, 25)));
}

function setActiveRoomStorage(roomCode) {
  if (roomCode) {
    localStorage.setItem(STORAGE_ACTIVE_ROOM, roomCode);
  } else {
    localStorage.removeItem(STORAGE_ACTIVE_ROOM);
  }
}

async function readBatteryNow() {
  if (!('getBattery' in navigator)) return currentBatteryPercent;
  try {
    const battery = await navigator.getBattery();
    currentBatteryPercent = Math.round(battery.level * 100);
    const dashBattery = document.getElementById('dash-battery-status');
    if (dashBattery) {
      dashBattery.textContent = `${currentBatteryPercent}%${battery.charging ? ' ⚡' : ''}`;
    }
    return currentBatteryPercent;
  } catch {
    return currentBatteryPercent;
  }
}

async function initBatteryStatus() {
  const dashBattery = document.getElementById('dash-battery-status');
  if (!('getBattery' in navigator)) {
    if (dashBattery) dashBattery.textContent = 'N/A';
    return;
  }
  try {
    const battery = await navigator.getBattery();
    const updateBattery = async () => {
      currentBatteryPercent = Math.round(battery.level * 100);
      if (dashBattery) {
        dashBattery.textContent = `${currentBatteryPercent}%${battery.charging ? ' ⚡' : ''}`;
      }
      if (activeRoom && currentUser) {
        await supabaseClient
          .from('room_members')
          .update({ battery: currentBatteryPercent })
          .eq('room_code', activeRoom.room_code)
          .eq('user_id', currentUser.id);
        if (lastMyLocation) {
          await pushMyLocationToDb(lastMyLocation.lat, lastMyLocation.lng, lastMyLocation.speed ?? null);
        }
      }
    };
    await updateBattery();
    battery.addEventListener('levelchange', updateBattery);
    battery.addEventListener('chargingchange', updateBattery);
  } catch {
    if (dashBattery) dashBattery.textContent = 'N/A';
  }
}

async function pushMyLocationToDb(lat, lng, speed = null) {
  if (!activeRoom || !currentUser) return;
  const cleanCode = String(activeRoom.room_code).trim().toUpperCase();
  const meta = currentUser.user_metadata || {};
  const namaUser = meta.full_name || currentUser.email;
  const bat = await readBatteryNow();

  const rowData = {
    room_code: cleanCode,
    user_id: String(currentUser.id),
    display_name: namaUser,
    user_name: namaUser,
    user_avatar: meta.avatar_url || '',
    latitude: lat,
    longitude: lng,
    speed: typeof speed === 'number' && !Number.isNaN(speed) ? speed : null,
    battery: typeof bat === 'number' ? bat : null,
    updated_at: new Date().toISOString()
  };

  const { error: upsertErr } = await supabaseClient
    .from('user_locations')
    .upsert(rowData, { onConflict: 'room_code,user_id' });

  if (upsertErr) {
    const { data: updatedRows } = await supabaseClient
      .from('user_locations')
      .update(rowData)
      .eq('room_code', cleanCode)
      .eq('user_id', String(currentUser.id))
      .select('user_id');

    if (!updatedRows || updatedRows.length === 0) {
      await supabaseClient.from('user_locations').insert(rowData);
    }
  }

  if (typeof bat === 'number') {
    await supabaseClient
      .from('room_members')
      .update({ battery: bat })
      .eq('room_code', cleanCode)
      .eq('user_id', String(currentUser.id));
  }
}

function haversineMeters(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const toRad = d => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function detectMotionLabel(loc) {
  const prev = lastKnownCoordsByUser[loc.user_id];
  const nowMs = loc.updated_at ? new Date(loc.updated_at).getTime() : Date.now();
  let speedMps = typeof loc.speed === 'number' && !Number.isNaN(loc.speed) && loc.speed >= 0
    ? loc.speed
    : null;

  if (speedMps === null && prev && typeof loc.latitude === 'number' && typeof loc.longitude === 'number') {
    const dtSec = Math.max((nowMs - prev.ts) / 1000, 1);
    const distM = haversineMeters(prev.lat, prev.lng, loc.latitude, loc.longitude);
    if (dtSec <= 120) {
      speedMps = distM / dtSec;
    }
  }

  if (typeof loc.latitude === 'number' && typeof loc.longitude === 'number') {
    lastKnownCoordsByUser[loc.user_id] = {
      lat: loc.latitude,
      lng: loc.longitude,
      ts: nowMs
    };
  }

  if (speedMps === null || speedMps < 0.6) return 'Diam';
  if (speedMps < 2.8) return 'Berjalan';
  if (speedMps < 6.0) return 'Berlari';
  return 'Berkendara';
}

function showPingToast(sender, message) {
  const toast = document.getElementById('ping-toast');
  const txt = document.getElementById('ping-toast-text');
  if (!toast || !txt) return;
  const isSos = /sos/i.test(message);
  toast.classList.toggle('sos-alert', isSos);
  txt.textContent = `${sender}: ${message}`;
  toast.classList.remove('hidden');
  clearTimeout(pingToastTimer);
  pingToastTimer = setTimeout(() => {
    toast.classList.add('hidden');
  }, 4500);
}

window.addEventListener('DOMContentLoaded', () => {
  initBatteryStatus();
  let progress = 0;
  const bar = document.getElementById('splash-bar');
  const txt = document.getElementById('splash-percent');
  const timer = setInterval(async () => {
    progress += 10;
    bar.style.width = `${progress}%`;
    txt.textContent = `${progress}%`;
    if (progress >= 100) {
      clearInterval(timer);
      await checkSession();
    }
  }, 160);
});

async function checkSession() {
  const { data: { session } } = await supabaseClient.auth.getSession();
  if (session?.user) {
    currentUser = session.user;
    await onLoggedIn();
  } else {
    showScreen('screen-login');
  }
}

supabaseClient.auth.onAuthStateChange(async (event, session) => {
  if (event === 'SIGNED_IN' && session?.user) {
    currentUser = session.user;
    await onLoggedIn();
  } else if (event === 'SIGNED_OUT') {
    currentUser = null;
    leaveRoomCleanup(false);
    showScreen('screen-login');
  }
});

async function onLoggedIn() {
  const meta = currentUser.user_metadata || {};
  document.getElementById('user-name').textContent = meta.full_name || currentUser.email;
  document.getElementById('user-avatar').src = meta.avatar_url || 'splash.jpeg';

  const rooms = await loadMyRooms();
  await registerPushNotification();

  const savedCode = localStorage.getItem(STORAGE_ACTIVE_ROOM);
  if (savedCode && !activeRoom) {
    const matched = rooms.find(r => r.room_code === savedCode);
    if (matched) {
      await enterRoom(matched, true);
      return;
    }
    const { data: roomFromDb } = await supabaseClient
      .from('rooms')
      .select('*')
      .eq('room_code', savedCode)
      .single();
    if (roomFromDb) {
      saveRoomToCache(roomFromDb);
      await enterRoom(roomFromDb, true);
      return;
    }
  }

  showScreen('screen-dashboard');
}

document.getElementById('btn-google-login').addEventListener('click', async () => {
  await supabaseClient.auth.signInWithOAuth({
    provider: 'google',
    options: { redirectTo: window.location.origin }
  });
});

document.getElementById('btn-logout').addEventListener('click', async () => {
  leaveRoomCleanup(true);
  await supabaseClient.auth.signOut();
});

async function registerPushNotification() {
  const pushStatusEl = document.getElementById('dash-push-status');
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    if (pushStatusEl) pushStatusEl.textContent = 'WebView';
    return;
  }

  if (Notification.permission === 'granted' && pushStatusEl) {
    pushStatusEl.textContent = 'Aktif';
  } else if (pushStatusEl) {
    pushStatusEl.textContent = Notification.permission === 'denied' ? 'Diblokir' : 'Belum Aktif';
  }

  try {
    const reg = await navigator.serviceWorker.register('/sw.js');
    if (Notification.permission !== 'granted') return;

    const sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY)
    });

    await supabaseClient.from('push_subscriptions').upsert({
      user_id: currentUser.id,
      subscription: sub.toJSON(),
      updated_at: new Date().toISOString()
    }, { onConflict: 'user_id' });

    if (pushStatusEl) pushStatusEl.textContent = 'Aktif';
  } catch (e) {
    console.warn('Push setup error:', e);
  }
}

document.getElementById('btn-enable-notif').addEventListener('click', async () => {
  if (!('Notification' in window)) return;
  const perm = await Notification.requestPermission();
  if (perm === 'granted') {
    await registerPushNotification();
    alert('Notifikasi berhasil diaktifkan.');
  } else {
    alert('Izin notifikasi belum diberikan.');
  }
});

document.getElementById('btn-quick-reenter').addEventListener('click', async () => {
  const cached = getCachedRooms();
  if (cached.length > 0) {
    await enterRoom(cached[0], true);
  } else {
    alert('Belum ada room tersimpan. Silakan buat atau gabung room dulu.');
  }
});

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - base64String.length % 4) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = window.atob(base64);
  return Uint8Array.from([...raw].map(c => c.charCodeAt(0)));
}

function renderRoomsList(rooms) {
  const listEl = document.getElementById('room-list');
  if (!rooms.length) {
    listEl.innerHTML = '<p class="muted-text">Belum ada room. Klik <b>+ Buat Room</b> untuk membuat room seperti "tes seto" atau "tes pacar".</p>';
    return;
  }

  listEl.innerHTML = '';
  rooms.forEach(room => {
    const card = document.createElement('div');
    card.className = 'room-card';
    card.innerHTML = `
      <div class="room-card-info">
        <h4>${room.room_name}</h4>
        <span>Kode: <b>${room.room_code}</b></span>
      </div>
      <span class="enter-pill">Masuk →</span>
    `;
    card.addEventListener('click', () => enterRoom(room, true));
    listEl.appendChild(card);
  });
}

async function loadMyRooms() {
  const cached = getCachedRooms();
  renderRoomsList(cached);

  if (!currentUser) return cached;

  const { data } = await supabaseClient
    .from('room_members')
    .select('room_code, rooms(id, room_code, room_name)')
    .eq('user_id', currentUser.id)
    .order('joined_at', { ascending: false });

  const dbRooms = (data || []).map(x => x.rooms).filter(Boolean);
  const mergedMap = new Map();
  [...dbRooms, ...cached].forEach(r => {
    if (r && r.room_code && !mergedMap.has(r.room_code)) {
      mergedMap.set(r.room_code, {
        id: r.id || null,
        room_code: r.room_code,
        room_name: r.room_name || `Room ${r.room_code}`
      });
    }
  });

  const merged = Array.from(mergedMap.values());
  localStorage.setItem(STORAGE_MY_ROOMS, JSON.stringify(merged.slice(0, 25)));
  renderRoomsList(merged);
  return merged;
}

document.getElementById('btn-refresh-rooms').addEventListener('click', loadMyRooms);

const modal = document.getElementById('modal-room');
const inputName = document.getElementById('input-room-name');
const inputCode = document.getElementById('input-room-code');

document.getElementById('btn-open-create').addEventListener('click', () => {
  modalMode = 'create';
  document.getElementById('modal-title').textContent = 'Buat Room Baru';
  inputName.classList.remove('hidden');
  inputCode.classList.add('hidden');
  inputName.value = '';
  modal.classList.remove('hidden');
});

document.getElementById('btn-open-join').addEventListener('click', () => {
  modalMode = 'join';
  document.getElementById('modal-title').textContent = 'Gabung Kode Room';
  inputName.classList.add('hidden');
  inputCode.classList.remove('hidden');
  inputCode.value = '';
  modal.classList.remove('hidden');
});

document.getElementById('btn-cancel-modal').addEventListener('click', () => modal.classList.add('hidden'));

document.getElementById('btn-submit-modal').addEventListener('click', async () => {
  if (modalMode === 'create') {
    const roomName = inputName.value.trim() || 'Room Baru';
    const roomCode = Math.random().toString(36).substring(2, 8).toUpperCase();
    const { data: room, error } = await supabaseClient
      .from('rooms')
      .insert({ room_code: roomCode, room_name: roomName, created_by: currentUser.id })
      .select()
      .single();
    if (error) return alert('Gagal membuat room: ' + error.message);

    saveRoomToCache(room);
    await saveMembership(room);
    modal.classList.add('hidden');
    await loadMyRooms();
    await enterRoom(room, true);
  } else {
    const code = inputCode.value.trim().toUpperCase();
    const { data: room } = await supabaseClient.from('rooms').select('*').eq('room_code', code).single();
    if (!room) return alert('Kode room tidak ditemukan.');

    saveRoomToCache(room);
    await saveMembership(room);
    modal.classList.add('hidden');
    await loadMyRooms();
    await enterRoom(room, true);
  }
});

async function saveMembership(room) {
  if (!currentUser) return;
  saveRoomToCache(room);
  const meta = currentUser.user_metadata || {};
  const bat = await readBatteryNow();
  await supabaseClient.from('room_members').upsert({
    room_id: room.id,
    room_code: String(room.room_code).trim().toUpperCase(),
    user_id: currentUser.id,
    user_name: meta.full_name || currentUser.email,
    user_avatar: meta.avatar_url || '',
    battery: typeof bat === 'number' ? bat : null
  }, { onConflict: 'room_code,user_id' });
}

async function enterRoom(room, shouldCenterMe = true) {
  activeRoom = {
    ...room,
    room_code: String(room.room_code).trim().toUpperCase()
  };
  setActiveRoomStorage(activeRoom.room_code);
  saveRoomToCache(activeRoom);

  document.getElementById('active-room-name').textContent = activeRoom.room_name;
  document.getElementById('active-room-code').textContent = `KODE: ${activeRoom.room_code}`;
  document.getElementById('last-ping-text').textContent = 'Belum ada pesan';
  showScreen('screen-map');

  if (!mapInstance) {
    mapInstance = L.map('map', {
      zoomControl: false,
      maxZoom: 20
    }).setView([-6.2, 106.8], 17);

    // Peta Jalan & Bangunan OpenStreetMap (Gratis, Jelas, Tanpa API Key)
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 20,
      maxNativeZoom: 19,
      attribution: '&copy; OpenStreetMap'
    }).addTo(mapInstance);
  } else {
    setTimeout(() => mapInstance.invalidateSize(), 200);
  }

  await saveMembership(activeRoom);
  await syncRoomMembersAndLocations(activeRoom.room_code, shouldCenterMe);

  if (realtimeChannel) {
    supabaseClient.removeChannel(realtimeChannel);
    realtimeChannel = null;
  }

  realtimeChannel = supabaseClient
    .channel(`room-${activeRoom.room_code}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'room_members', filter: `room_code=eq.${activeRoom.room_code}` }, () => syncRoomMembersAndLocations(activeRoom.room_code, false))
    .on('postgres_changes', { event: '*', schema: 'public', table: 'user_locations', filter: `room_code=eq.${activeRoom.room_code}` }, () => syncRoomMembersAndLocations(activeRoom.room_code, false))
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'room_pings', filter: `room_code=eq.${activeRoom.room_code}` }, (payload) => {
      const p = payload.new;
      document.getElementById('last-ping-text').textContent = `${p.sender_name}: ${p.message}`;
      showPingToast(p.sender_name, p.message);
    })
    .subscribe();

  if (syncPollTimer) clearInterval(syncPollTimer);
  syncPollTimer = setInterval(() => {
    if (activeRoom) {
      syncRoomMembersAndLocations(activeRoom.room_code, false);
    }
  }, 3500);

  if (gpsWatchId !== null) {
    navigator.geolocation.clearWatch(gpsWatchId);
    gpsWatchId = null;
  }

  const dashGps = document.getElementById('dash-gps-status');
  if ('geolocation' in navigator) {
    if (dashGps) dashGps.textContent = 'GPS Aktif';
    navigator.geolocation.getCurrentPosition(async (pos) => {
      lastMyLocation = {
        lat: pos.coords.latitude,
        lng: pos.coords.longitude,
        speed: pos.coords.speed
      };
      await pushMyLocationToDb(pos.coords.latitude, pos.coords.longitude, pos.coords.speed);
      await syncRoomMembersAndLocations(activeRoom.room_code, shouldCenterMe);
    }, (err) => console.warn(err), { enableHighAccuracy: true, timeout: 10000 });

    gpsWatchId = navigator.geolocation.watchPosition(async (pos) => {
      if (!activeRoom || !currentUser) return;
      lastMyLocation = {
        lat: pos.coords.latitude,
        lng: pos.coords.longitude,
        speed: pos.coords.speed
      };
      await pushMyLocationToDb(pos.coords.latitude, pos.coords.longitude, pos.coords.speed);
      await syncRoomMembersAndLocations(activeRoom.room_code, false);
      if (shouldCenterMe && mapInstance) {
        mapInstance.setView([pos.coords.latitude, pos.coords.longitude], 19);
        shouldCenterMe = false;
      }
    }, (err) => console.warn(err), { enableHighAccuracy: true, maximumAge: 2000 });
  } else if (dashGps) {
    dashGps.textContent = 'Tidak Didukung';
  }
}

document.getElementById('btn-focus-me').addEventListener('click', () => {
  if (!mapInstance) return;
  mapInstance.invalidateSize();
  if (lastMyLocation) {
    mapInstance.flyTo([lastMyLocation.lat, lastMyLocation.lng], 19, { animate: true, duration: 0.8 });
    return;
  }
  if ('geolocation' in navigator) {
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        lastMyLocation = {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          speed: pos.coords.speed
        };
        mapInstance.flyTo([pos.coords.latitude, pos.coords.longitude], 19, { animate: true, duration: 0.8 });
        await pushMyLocationToDb(pos.coords.latitude, pos.coords.longitude, pos.coords.speed);
        if (activeRoom) {
          await syncRoomMembersAndLocations(activeRoom.room_code, false);
        }
      },
      (err) => {
        alert('Lokasi belum terbaca. Pastikan izin Lokasi/GPS diaktifkan: ' + err.message);
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  }
});

document.getElementById('btn-sos').addEventListener('click', () => {
  sendPing('🚨 SOS! Butuh bantuan segera!');
});

document.querySelectorAll('.quick-ping-btn[data-ping]').forEach(btn => {
  btn.addEventListener('click', () => {
    const msg = btn.getAttribute('data-ping');
    if (msg) sendPing(msg);
  });
});

document.getElementById('btn-back-hub').addEventListener('click', async () => {
  leaveRoomCleanup(true);
  showScreen('screen-dashboard');
  await loadMyRooms();
});

document.getElementById('btn-copy-code').addEventListener('click', () => {
  if (activeRoom) {
    navigator.clipboard.writeText(activeRoom.room_code);
    alert(`Kode ${activeRoom.room_code} disalin`);
  }
});

document.getElementById('btn-arrived').addEventListener('click', () => sendPing('Aku dah sampe!'));
document.getElementById('btn-send-ping').addEventListener('click', () => {
  const inp = document.getElementById('input-ping-msg');
  if (!inp.value.trim()) return;
  sendPing(inp.value.trim());
  inp.value = '';
});

async function sendPing(text) {
  if (!activeRoom || !currentUser) return;
  const meta = currentUser.user_metadata || {};
  await supabaseClient.from('room_pings').insert({
    room_code: activeRoom.room_code,
    sender_id: currentUser.id,
    sender_name: meta.full_name || currentUser.email,
    message: text
  });
  document.getElementById('last-ping-text').textContent = `${meta.full_name || currentUser.email}: ${text}`;
  showPingToast(meta.full_name || currentUser.email, text);
}

function leaveRoomCleanup(clearSavedRoom = false) {
  if (clearSavedRoom) {
    setActiveRoomStorage(null);
  }
  if (gpsWatchId !== null) navigator.geolocation.clearWatch(gpsWatchId);
  gpsWatchId = null;
  if (syncPollTimer) clearInterval(syncPollTimer);
  syncPollTimer = null;
  if (realtimeChannel) supabaseClient.removeChannel(realtimeChannel);
  realtimeChannel = null;
  Object.values(markers).forEach(m => mapInstance && mapInstance.removeLayer(m));
  markers = {};
  activeRoom = null;
}

function buildAvatarDivIcon(member, motionText, batteryText) {
  const initials = (member.user_name || 'U')
    .split(/\s+/)
    .slice(0, 2)
    .map(w => w[0]?.toUpperCase() || '')
    .join('') || 'U';

  const avatarHtml = member.user_avatar
    ? `<img src="${member.user_avatar}" alt="${member.user_name}" onerror="this.style.display='none';this.parentNode.textContent='${initials}';" />`
    : initials;

  return L.divIcon({
    className: '',
    iconSize: [130, 88],
    iconAnchor: [65, 68],
    html: `
      <div class="damz-marker-wrap">
        <div class="damz-marker-badge">${member.user_name}</div>
        <div class="damz-marker-avatar">${avatarHtml}</div>
        <div class="damz-marker-pin-tip"></div>
        <div class="damz-marker-meta">${motionText} • 🔋 ${batteryText}</div>
      </div>
    `
  });
}

async function syncRoomMembersAndLocations(roomCode, centerOnMe = false) {
  if (!roomCode || !mapInstance) return;
  const cleanCode = String(roomCode).trim().toUpperCase();

  const [membersRes, locsRes] = await Promise.all([
    supabaseClient.from('room_members').select('*').eq('room_code', cleanCode),
    supabaseClient.from('user_locations').select('*').eq('room_code', cleanCode)
  ]);

  const membersMap = new Map();

  (membersRes.data || []).forEach(m => {
    const uid = m.user_id ? String(m.user_id) : '';
    if (!uid) return;
    membersMap.set(uid, {
      user_id: uid,
      user_name: m.display_name || m.user_name || 'Anggota',
      user_avatar: m.user_avatar || '',
      latitude: null,
      longitude: null,
      speed: null,
      battery: typeof m.battery === 'number' ? m.battery : null,
      updated_at: m.joined_at || null
    });
  });

  (locsRes.data || []).forEach(loc => {
    const uid = loc.user_id ? String(loc.user_id) : '';
    if (!uid) return;
    const existing = membersMap.get(uid) || {
      user_id: uid,
      user_name: loc.display_name || loc.user_name || 'Anggota',
      user_avatar: ''
    };
    const latNum = loc.latitude !== null && loc.latitude !== undefined ? Number(loc.latitude) : NaN;
    const lngNum = loc.longitude !== null && loc.longitude !== undefined ? Number(loc.longitude) : NaN;

    membersMap.set(uid, {
      ...existing,
      user_name: loc.display_name || loc.user_name || existing.user_name,
      user_avatar: loc.user_avatar || existing.user_avatar || '',
      latitude: Number.isFinite(latNum) ? latNum : existing.latitude,
      longitude: Number.isFinite(lngNum) ? lngNum : existing.longitude,
      speed: typeof loc.speed === 'number' ? loc.speed : existing.speed,
      battery: typeof loc.battery === 'number' ? loc.battery : existing.battery,
      updated_at: loc.updated_at || existing.updated_at
    });
  });

  if (currentUser) {
    const uid = String(currentUser.id);
    const meta = currentUser.user_metadata || {};
    const cur = membersMap.get(uid) || {
      user_id: uid,
      user_name: meta.full_name || currentUser.email,
      user_avatar: meta.avatar_url || ''
    };
    membersMap.set(uid, {
      ...cur,
      user_name: meta.full_name || currentUser.email,
      user_avatar: meta.avatar_url || cur.user_avatar || '',
      latitude: typeof cur.latitude === 'number' ? cur.latitude : (lastMyLocation ? lastMyLocation.lat : null),
      longitude: typeof cur.longitude === 'number' ? cur.longitude : (lastMyLocation ? lastMyLocation.lng : null),
      battery: currentBatteryPercent !== null ? currentBatteryPercent : cur.battery,
      updated_at: cur.updated_at || new Date().toISOString()
    });
  }

  const allMembers = Array.from(membersMap.values());
  const chips = document.getElementById('member-chips');
  if (chips) chips.innerHTML = '';
  const countEl = document.getElementById('member-count');
  if (countEl) countEl.textContent = allMembers.length;

  const activeIds = new Set(allMembers.map(m => m.user_id));
  Object.keys(markers).forEach(uid => {
    if (!activeIds.has(uid)) {
      mapInstance.removeLayer(markers[uid]);
      delete markers[uid];
    }
  });

  allMembers.forEach(member => {
    const isMe = currentUser && member.user_id === String(currentUser.id);
    const motionText = detectMotionLabel(member);
    const batteryVal = isMe && currentBatteryPercent !== null
      ? currentBatteryPercent
      : (typeof member.battery === 'number' ? member.battery : null);
    const batteryText = batteryVal !== null ? `${batteryVal}%` : '--%';

    const hasCoords =
      typeof member.latitude === 'number' &&
      typeof member.longitude === 'number' &&
      Number.isFinite(member.latitude) &&
      Number.isFinite(member.longitude);

    if (chips) {
      const el = document.createElement('span');
      el.className = 'chip';
      const labelName = isMe ? `${member.user_name} (Kamu)` : member.user_name;
      const gpsTag = hasCoords ? '' : ' • GPS off';
      el.textContent = `${labelName} • ${motionText} • 🔋 ${batteryText}${gpsTag}`;
      el.addEventListener('click', () => {
        if (hasCoords) {
          mapInstance.flyTo([member.latitude, member.longitude], 19, { animate: true, duration: 0.8 });
        } else {
          alert(`Lokasi GPS ${member.user_name} belum terkirim. Pastikan izin lokasi di HP tersebut aktif.`);
        }
      });
      chips.appendChild(el);
    }

    if (hasCoords) {
      const labelName = isMe ? `${member.user_name} (Kamu)` : member.user_name;
      const icon = buildAvatarDivIcon(member, motionText, batteryText);
      const popupText = `<b>${labelName}</b><br/>Status: ${motionText}<br/>Baterai: ${batteryText}`;
      if (markers[member.user_id]) {
        markers[member.user_id].setLatLng([member.latitude, member.longitude]);
        markers[member.user_id].setIcon(icon);
        markers[member.user_id].setPopupContent(popupText);
      } else {
        markers[member.user_id] = L.marker([member.latitude, member.longitude], {
          icon,
          zIndexOffset: isMe ? 1000 : 500
        })
          .addTo(mapInstance)
          .bindPopup(popupText);
      }
      if (isMe && centerOnMe) {
        mapInstance.setView([member.latitude, member.longitude], 19);
      }
    }
  });
}