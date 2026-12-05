const SUPABASE_URL = 'https://bwisdglenlxnudinzxdh.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_VLqk0biqmhQTu7TmADVDsQ_MBJ4F3ut';
const VAPID_PUBLIC_KEY = 'BKHdPZQWWNnX974pT0P1_xqWhNezX6vWPEGDM1N0D9puAwPhXSj0n_Clows7kSnOK12YJ5SF045z6bFb9a1e1U';

const supabaseClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
});

let currentUser = null;
let activeRoom = null;
let mapInstance = null;
let markers = {};
let gpsWatchId = null;
let realtimeChannel = null;
let modalMode = 'create';

function showScreen(id) {
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
  document.getElementById(id).classList.add('active');
}

window.addEventListener('DOMContentLoaded', () => {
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
    onLoggedIn();
  } else {
    showScreen('screen-login');
  }
}

supabaseClient.auth.onAuthStateChange((event, session) => {
  if (event === 'SIGNED_IN' && session?.user) {
    currentUser = session.user;
    onLoggedIn();
  } else if (event === 'SIGNED_OUT') {
    currentUser = null;
    showScreen('screen-login');
  }
});

async function onLoggedIn() {
  const meta = currentUser.user_metadata || {};
  document.getElementById('user-name').textContent = meta.full_name || currentUser.email;
  document.getElementById('user-avatar').src = meta.avatar_url || 'splash.jpeg';
  showScreen('screen-dashboard');
  await loadMyRooms();
  await registerPushNotification();
}

document.getElementById('btn-google-login').addEventListener('click', async () => {
  await supabaseClient.auth.signInWithOAuth({
    provider: 'google',
    options: { redirectTo: window.location.origin }
  });
});

document.getElementById('btn-logout').addEventListener('click', async () => {
  leaveRoomCleanup();
  await supabaseClient.auth.signOut();
});

async function registerPushNotification() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return;
  try {
    const reg = await navigator.serviceWorker.register('/sw.js');
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') return;

    const sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY)
    });

    await supabaseClient.from('push_subscriptions').upsert({
      user_id: currentUser.id,
      subscription: sub.toJSON(),
      updated_at: new Date().toISOString()
    }, { onConflict: 'user_id' });
  } catch (e) {
    console.warn('Push setup error:', e);
  }
}

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - base64String.length % 4) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = window.atob(base64);
  return Uint8Array.from([...raw].map(c => c.charCodeAt(0)));
}

async function loadMyRooms() {
  const listEl = document.getElementById('room-list');
  listEl.innerHTML = '<p class="muted-text">Memuat daftar room...</p>';

  const { data } = await supabaseClient
    .from('room_members')
    .select('room_code, rooms(id, room_code, room_name)')
    .eq('user_id', currentUser.id)
    .order('joined_at', { ascending: false });

  const rooms = (data || []).map(x => x.rooms).filter(Boolean);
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
    card.addEventListener('click', () => enterRoom(room));
    listEl.appendChild(card);
  });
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

    await saveMembership(room);
    modal.classList.add('hidden');
    await loadMyRooms();
    enterRoom(room);
  } else {
    const code = inputCode.value.trim().toUpperCase();
    const { data: room } = await supabaseClient.from('rooms').select('*').eq('room_code', code).single();
    if (!room) return alert('Kode room tidak ditemukan.');

    await saveMembership(room);
    modal.classList.add('hidden');
    await loadMyRooms();
    enterRoom(room);
  }
});

async function saveMembership(room) {
  const meta = currentUser.user_metadata || {};
  await supabaseClient.from('room_members').upsert({
    room_id: room.id,
    room_code: room.room_code,
    user_id: currentUser.id,
    user_name: meta.full_name || currentUser.email,
    user_avatar: meta.avatar_url || ''
  }, { onConflict: 'room_code,user_id' });
}

async function enterRoom(room) {
  activeRoom = room;
  document.getElementById('active-room-name').textContent = room.room_name;
  document.getElementById('active-room-code').textContent = `KODE: ${room.room_code}`;
  document.getElementById('last-ping-text').textContent = 'Belum ada pesan';
  showScreen('screen-map');

  if (!mapInstance) {
    mapInstance = L.map('map').setView([-6.2, 106.8], 15);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap'
    }).addTo(mapInstance);
  } else {
    setTimeout(() => mapInstance.invalidateSize(), 200);
  }
  await fetchLocations(room.room_code);

  realtimeChannel = supabaseClient
    .channel(`room-${room.room_code}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'user_locations', filter: `room_code=eq.${room.room_code}` }, () => fetchLocations(room.room_code))
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'room_pings', filter: `room_code=eq.${room.room_code}` }, (payload) => {
      const p = payload.new;
      document.getElementById('last-ping-text').textContent = `${p.sender_name}: ${p.message}`;
    })
    .subscribe();

  if ('geolocation' in navigator) {
    gpsWatchId = navigator.geolocation.watchPosition(async (pos) => {
      const meta = currentUser.user_metadata || {};
      await supabaseClient.from('user_locations').upsert({
        room_code: room.room_code,
        user_id: currentUser.id,
        user_name: meta.full_name || currentUser.email,
        latitude: pos.coords.latitude,
        longitude: pos.coords.longitude,
        updated_at: new Date().toISOString()
      }, { onConflict: 'room_code,user_id' });
    }, (err) => console.warn(err), { enableHighAccuracy: true, maximumAge: 3000 });
  }
}

document.getElementById('btn-back-hub').addEventListener('click', async () => {
  leaveRoomCleanup();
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
}

function leaveRoomCleanup() {
  if (gpsWatchId !== null) navigator.geolocation.clearWatch(gpsWatchId);
  gpsWatchId = null;
  if (realtimeChannel) supabaseClient.removeChannel(realtimeChannel);
  realtimeChannel = null;
  Object.values(markers).forEach(m => mapInstance && mapInstance.removeLayer(m));
  markers = {};
  activeRoom = null;
}

async function fetchLocations(roomCode) {
  const { data } = await supabaseClient.from('user_locations').select('*').eq('room_code', roomCode);
  if (!data) return;

  const chips = document.getElementById('member-chips');
  chips.innerHTML = '';
  document.getElementById('member-count').textContent = data.length;

  data.forEach(loc => {
    const el = document.createElement('span');
    el.className = 'chip';
    el.textContent = loc.user_id === currentUser.id ? `${loc.user_name} (Kamu)` : loc.user_name;
    chips.appendChild(el);

    if (loc.latitude && loc.longitude && mapInstance) {
      if (markers[loc.user_id]) {
        markers[loc.user_id].setLatLng([loc.latitude, loc.longitude]);
      } else {
        markers[loc.user_id] = L.marker([loc.latitude, loc.longitude]).addTo(mapInstance).bindPopup(`<b>${loc.user_name}</b>`);
      }
      if (loc.user_id === currentUser.id) mapInstance.setView([loc.latitude, loc.longitude], 16);
    }
  });
}