import { createClient } from "https://esm.sh/@supabase/supabase-js@2.57.4";

const C = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const J = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...C, "Content-Type": "application/json" },
  });
const H = async (value: string) =>
  Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)),
    ),
  ).map((byte) => byte.toString(16).padStart(2, "0")).join("");
const S = () =>
  createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );
const E = (value: unknown) => String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
async function notifySlack(order: any, note = "") {
  const webhook = Deno.env.get("SLACK_ORDER_WEBHOOK_URL");
  if (!webhook) return { configured: false, sent: false };
  const payload = {
    text: `SEVERUS LIAN 新訂單｜${order.channel_name}｜${order.order_no}`,
    blocks: [
      { type: "header", text: { type: "plain_text", text: "🔔 收到新訂單", emoji: true } },
      { type: "section", fields: [
        { type: "mrkdwn", text: `*通路商*\n${E(order.channel_name)}` },
        { type: "mrkdwn", text: `*訂單編號*\n${E(order.order_no)}` },
        { type: "mrkdwn", text: `*商品件數*\n${Number(order.total_qty || 0)}` },
        { type: "mrkdwn", text: `*訂單金額*\n${E(order.currency_code)} ${Number(order.total_amount || 0).toLocaleString("en-US")}` },
      ] },
      ...(note ? [{ type: "section", text: { type: "mrkdwn", text: `*補貨匯入提醒*\n${E(note)}` } }] : []),
      { type: "actions", elements: [{ type: "button", text: { type: "plain_text", text: "開啟訂單系統", emoji: true }, url: "https://severuslian.github.io/ordersystem/catalog-tool.html", style: "primary" }] },
    ],
  };
  try { const response = await fetch(webhook, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload), signal: AbortSignal.timeout(5000) }); return { configured: true, sent: response.ok }; }
  catch (error) { console.error("Slack notification error", error); return { configured: true, sent: false }; }
}

async function session(sb: any, token: unknown, role: string) {
  if (typeof token !== "string" || token.length < 40) return null;
  const hash = await H(token);
  const { data } = await sb.from("sl_access_sessions")
    .select("access_role,channel_code,expires_at")
    .eq("token_hash", hash)
    .eq("access_role", role)
    .gt("expires_at", new Date().toISOString())
    .maybeSingle();
  return data || null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: C });
  try {
    const body = await req.json();
    const sb = S();
    const sess = await session(sb, body.accessToken, "admin");
    if (!sess) return J({ error: "ADMIN_REQUIRED" }, 403);

    if (body.action === "list") {
      const { data, error } = await sb.from("sl_orders").select("*")
        .order("created_at", { ascending: false });
      if (error) throw error;
      return J({ orders: data });
    }

    if (body.action === "change-requests-list") {
      const { data: requests, error } = await sb.from("sl_order_change_requests")
        .select("id,order_id,channel_code,message,status,admin_note,created_at,handled_at")
        .order("created_at", { ascending: false });
      if (error) throw error;
      const ids = (requests || []).map((request: any) => request.order_id);
      const { data: orderRows, error: orderError } = ids.length
        ? await sb.from("sl_orders").select("id,order_no,channel_name,status").in("id", ids)
        : { data: [], error: null };
      if (orderError) throw orderError;
      const orderMap = Object.fromEntries((orderRows || []).map((order: any) => [order.id, order]));
      return J({ requests: (requests || []).map((request: any) => ({ ...request, order: orderMap[request.order_id] || null })) });
    }

    if (body.action === "change-request-status") {
      const status = String(body.status || "").trim().toLowerCase();
      if (!['handled', 'rejected'].includes(status) || !String(body.requestId || '').trim()) return J({ error: "INVALID_REQUEST" }, 400);
      const { data, error } = await sb.from("sl_order_change_requests")
        .update({ status, admin_note: String(body.adminNote || '').trim().slice(0, 2000) || null, handled_at: new Date().toISOString() })
        .eq("id", String(body.requestId).trim()).select("id,status,admin_note,handled_at").single();
      if (error) throw error;
      return J({ ok: true, request: data });
    }

    if (body.action === "create") {
      const code = String(body.channelCode || "").trim().toUpperCase();
      const currencyCode = String(body.currencyCode || "").trim().toUpperCase();
      if (!code || !currencyCode || !Array.isArray(body.items) || !body.items.length) {
        return J({ error: "INVALID_ORDER" }, 400);
      }

      const { data: cfg, error: cfgError } = await sb.from("sl_settings")
        .select("channels,currencies").eq("id", 1).single();
      if (cfgError) throw cfgError;
      const channel = (cfg?.channels || []).find((entry: any) =>
        String(entry.code || "").trim().toUpperCase() === code
      );
      const currency = (cfg?.currencies || []).find((entry: any) =>
        String(entry.code || "").trim().toUpperCase() === currencyCode
      );
      if (!channel) return J({ error: "INVALID_CHANNEL_CODE" }, 400);
      if (!currency || Number(currency.rate) <= 0) {
        return J({ error: "INVALID_CURRENCY" }, 400);
      }

      const sourceOrderNo = String(body.sourceOrderNo || "").trim();
      const sourceBranch = String(body.sourceBranch || "").trim();
      const sourceImportHash = String(body.sourceImportHash || "").trim();
      if (sourceOrderNo) {
        const incoming = body.items.map((item: any) => `${String(item?.productId || "").trim()}:${Number(item?.qty || 0)}`).sort().join("|");
        const { data: pendingManual, error: pendingError } = await sb.from("sl_orders")
          .select("id,order_no,items")
          .eq("channel_code", code)
          .eq("status", "pending")
          .is("source_order_no", null);
        if (pendingError) throw pendingError;
        const matchedManual = (pendingManual || []).find((order: any) =>
          (order.items || []).map((item: any) => `${String(item.productId || "").trim()}:${Number(item.qty || 0)}`).sort().join("|") === incoming
        );
        if (matchedManual) return J({ ok: true, duplicate: true, manualDuplicate: true, order: { id: matchedManual.id, orderNo: matchedManual.order_no } });
      }
      const rpcName = sourceOrderNo ? "sl_create_restock_order_atomic" : "sl_create_order_atomic";
      const rpcPayload = sourceOrderNo ? {
        p_buyer_email: String(channel.email || "").trim().toLowerCase(),
        p_channel_code: code,
        p_currency_code: currencyCode,
        p_language: String(channel.lang || body.language || "en"),
        p_items: body.items.map((item: any) => ({ productId: String(item?.productId || "").trim(), qty: item?.qty })),
        p_source_order_no: sourceOrderNo,
        p_source_branch: sourceBranch,
        p_source_import_hash: sourceImportHash || null,
      } : {
        p_buyer_email: String(channel.email || "").trim().toLowerCase(),
        p_channel_code: code,
        p_currency_code: currencyCode,
        p_language: String(channel.lang || body.language || "en"),
        p_items: body.items.map((item: any) => ({
          productId: String(item?.productId || "").trim(),
          qty: item?.qty,
        })),
      };
      const { data, error } = await sb.rpc(rpcName, rpcPayload);
      if (error) {
        const message = String(error.message || "");
        if (
          error.code === "23505" ||
          message.includes("sl_orders_one_pending_per_channel")
        ) return J({ error: "PENDING_ORDER_EXISTS" }, 409);
        if (message.includes("INSUFFICIENT_STOCK:")) {
          return J({
            error: "INSUFFICIENT_STOCK",
            productId: message.split("INSUFFICIENT_STOCK:")[1]?.trim() || "",
          }, 409);
        }
        if (
          message.includes("INVALID_QTY") ||
          message.includes("PRODUCT_NOT_FOUND") ||
          message.includes("EMPTY_ORDER")
        ) return J({ error: "INVALID_ITEMS" }, 400);
        throw error;
      }
      if (data?.duplicate === true) {
        return J({ ok: true, duplicate: true, order: data });
      }
      const createdOrder = Array.isArray(data) ? data[0] : data;
      let notification = { configured: Boolean(Deno.env.get("SLACK_ORDER_WEBHOOK_URL")), sent: false };
      if (createdOrder?.id) {
        const { data: orderForNotification } = await sb.from("sl_orders").select("order_no,channel_name,total_qty,total_amount,currency_code").eq("id", createdOrder.id).maybeSingle();
        if (orderForNotification) notification = await notifySlack(orderForNotification, String(body.slackNote || "").slice(0, 2000));
      }
      return J({ ok: true, order: data, notification });
    }

    if (body.action === "status") {
      const { error } = await sb.rpc("sl_update_order_status_atomic", {
        p_order_id: body.orderId,
        p_status: body.status,
      });
      if (error) throw error;
      return J({ ok: true });
    }

    if (body.action === "update-items") {
      const { data, error } = await sb.rpc("sl_update_order_items_atomic", {
        p_order_id: body.orderId,
        p_items: body.items,
      });
      if (error) {
        const message = String(error.message || "");
        if (message.includes("INSUFFICIENT_STOCK:")) {
          return J({
            error: "INSUFFICIENT_STOCK",
            productId: message.split("INSUFFICIENT_STOCK:")[1]?.trim() || "",
          });
        }
        if (message.includes("ORDER_NOT_EDITABLE")) {
          return J({ error: "ORDER_NOT_EDITABLE" });
        }
        if (message.includes("EMPTY_ORDER")) return J({ error: "EMPTY_ORDER" });
        if (
          message.includes("INVALID_QTY") ||
          message.includes("INVALID_PRODUCT") ||
          message.includes("ITEM_SET_MISMATCH") ||
          message.includes("DUPLICATE_PRODUCT") ||
          message.includes("INVALID_PRICE") ||
          message.includes("INVALID_RATE") ||
          message.includes("CHANNEL_NOT_FOUND") ||
          message.includes("CURRENCY_NOT_FOUND")
        ) return J({ error: "INVALID_ITEMS" });
        throw error;
      }
      return J({ ok: true, order: data });
    }

    return J({ error: "BAD_ACTION" }, 400);
  } catch (error) {
    return J({ error: error instanceof Error ? error.message : String(error) }, 400);
  }
});
