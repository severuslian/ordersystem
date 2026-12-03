import { createClient } from "https://esm.sh/@supabase/supabase-js@2.57.4";

const C = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type" };
const J = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...C, "Content-Type": "application/json" } });
const H = async (value: string) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)))).map((byte) => byte.toString(16).padStart(2, "0")).join("");
const S = () => createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false, autoRefreshToken: false } });

async function session(sb: any, token: unknown) {
  if (typeof token !== "string" || token.length < 40) return null;
  const { data } = await sb.from("sl_access_sessions").select("access_role,channel_code,expires_at")
    .eq("token_hash", await H(token)).eq("access_role", "buyer").gt("expires_at", new Date().toISOString()).maybeSingle();
  return data || null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: C });
  try {
    const body = await req.json();
    const sb = S();
    const sess = await session(sb, body.accessToken);
    if (!sess) return J({ error: "LOGIN_REQUIRED" }, 403);
    const code = String(sess.channel_code || "").trim().toUpperCase();
    if (!code) return J({ error: "CHANNEL_NOT_FOUND" }, 403);

    if (body.action === "list") {
      const { data: orders, error: orderError } = await sb.from("sl_orders")
        .select("id,order_no,channel_name,currency_code,language,total_qty,total_amount,total_twd,status,items,created_at,shipped_at,updated_at")
        .eq("channel_code", code).order("created_at", { ascending: false });
      if (orderError) throw orderError;
      const ids = (orders || []).map((order: any) => order.id);
      const { data: requests, error: requestError } = ids.length
        ? await sb.from("sl_order_change_requests").select("id,order_id,message,status,admin_note,created_at,handled_at").in("order_id", ids).order("created_at", { ascending: false })
        : { data: [], error: null };
      if (requestError) throw requestError;
      return J({ orders: orders || [], requests: requests || [] });
    }

    if (body.action === "request-change") {
      const orderId = String(body.orderId || "").trim();
      const message = String(body.message || "").trim();
      if (!orderId || message.length < 1 || message.length > 2000) return J({ error: "INVALID_REQUEST" }, 400);
      const { data: order, error: orderError } = await sb.from("sl_orders").select("id,status,channel_code").eq("id", orderId).eq("channel_code", code).maybeSingle();
      if (orderError) throw orderError;
      if (!order) return J({ error: "ORDER_NOT_FOUND" }, 404);
      if (order.status !== "pending") return J({ error: "ORDER_NOT_EDITABLE" }, 409);
      const { data, error } = await sb.from("sl_order_change_requests").insert({ order_id: orderId, channel_code: code, message }).select("id,order_id,message,status,created_at").single();
      if (error) throw error;
      return J({ ok: true, request: data });
    }
    return J({ error: "BAD_ACTION" }, 400);
  } catch (error) {
    console.error("buyer-orders error", error instanceof Error ? error.message : "unknown");
    return J({ error: "BUYER_ORDERS_FAILED" }, 500);
  }
});
