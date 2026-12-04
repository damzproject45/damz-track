import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

const VAPID_PUBLIC_KEY = Deno.env.get("VAPID_PUBLIC_KEY")!;
const VAPID_PRIVATE_KEY = Deno.env.get("VAPID_PRIVATE_KEY")!;
const VAPID_SUBJECT = Deno.env.get("VAPID_SUBJECT") || "mailto:admin@damztrack.app";
const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);

serve(async (req) => {
  try {
    const payload = await req.json();
    const record = payload.record;
    if (!record) return new Response("No record", { status: 400 });

    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

    const { data: members } = await supabase
      .from("room_members")
      .select("user_id")
      .eq("room_code", record.room_code)
      .neq("user_id", record.sender_id);

    const targetIds = (members || []).map((m) => m.user_id);
    if (!targetIds.length) return new Response("No target members", { status: 200 });

    const { data: subs } = await supabase
      .from("push_subscriptions")
      .select("subscription")
      .in("user_id", targetIds);

    const notifPayload = JSON.stringify({
      title: `DAMZ TRACK • ${record.room_code}`,
      body: `${record.sender_name || "Anggota"}: ${record.message}`,
    });

    await Promise.all(
      (subs || []).map(async (row) => {
        try {
          await webpush.sendNotification(row.subscription, notifPayload);
        } catch (err) {
          console.warn("Push gagal ke satu perangkat:", err);
        }
      })
    );

    return new Response(JSON.stringify({ ok: true }), {
      headers: { "Content-Type": "application/json" },
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: String(err) }), { status: 500 });
  }
});