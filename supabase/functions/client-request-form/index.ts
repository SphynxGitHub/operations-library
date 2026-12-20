// ================================================================================================
// FUNCTION: client-request-form
//
// WHAT IT DOES:   Gives the client's request form page its data, and saves what the client fills in.
//                 The page (request-form.html on your site) opens from a private link we send the client.
//                   GET  ?t=<token>                 returns the form: what we are waiting on, and any answers already given
//                   POST {t, itemId, value}         saves the client's answer for one item
//
// WHO CAN CALL:   Anyone who has the token (43 random characters, so it cannot be guessed; no login). An unknown,
//                 revoked or badly formed token gets the same 404, so nothing can be learned by trying tokens.
//
// READS/CHANGES:  Reads one row of client_request_forms; saves answers in client_request_form_answers. The app picks
//                 the answers up and fills the matching slots on the tasks. It returns only the client's name, the
//                 form's title and message, the items to fill in and their own answers. A token can only answer
//                 the items that are in its own form.
//
// NEEDS:          2026_12e_request_forms.sql
// ================================================================================================

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Content-Type": "application/json",
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex",
  "Referrer-Policy": "no-referrer"
};

const TOKEN_RE = /^[A-Za-z0-9_-]{32,64}$/;
const MAX_BODY = 12000;
const VALUE_MIN = 1;
const VALUE_MAX = 4000;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: corsHeaders });
const notFound = () => json({ error: "not_found" }, 404);

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "GET" && req.method !== "POST") return json({ error: "Use GET or POST" }, 405);

  try {
    const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

    if (req.method === "POST") {
      const text = await req.text();
      if (text.length > MAX_BODY) return json({ error: "too_large" }, 413);
      let body: any;
      try { body = JSON.parse(text); } catch { return json({ error: "bad_request", message: "Body must be valid JSON." }, 400); }

      const token = String(body?.t || "");
      if (!TOKEN_RE.test(token)) return notFound();
      const itemId = String(body?.itemId || "");
      const value = String(body?.value ?? "").trim();
      if (value.length < VALUE_MIN) return json({ error: "bad_request", message: "Please fill this in first." }, 400);
      if (value.length > VALUE_MAX) return json({ error: "bad_request", message: `Please keep this under ${VALUE_MAX} characters.` }, 400);

      const { data: form, error: formErr } = await supabase
        .from("client_request_forms").select("items, revoked").eq("token", token).maybeSingle();
      if (formErr) { console.error("client-request-form lookup failed:", formErr.message); return json({ error: "server_error" }, 500); }
      if (!form || form.revoked) return notFound();
      const ids: string[] = (Array.isArray(form.items) ? form.items : []).map((i: any) => String(i?.id || "")).filter(Boolean);
      if (!ids.includes(itemId)) return json({ error: "bad_request", message: "That item is not on this form." }, 400);

      const { error: upErr } = await supabase.from("client_request_form_answers")
        .upsert({ token, item_id: itemId, value, answered_at: new Date().toISOString(), ingested_at: null }, { onConflict: "token,item_id" });
      if (upErr) { console.error("client-request-form save failed:", upErr.message); return json({ error: "server_error" }, 500); }
      return json({ ok: true });
    }

    const token = new URL(req.url).searchParams.get("t") || "";
    if (!TOKEN_RE.test(token)) return notFound();
    const { data, error } = await supabase
      .from("client_request_forms")
      .select("client_name, title, intro, contact_email, items, revoked")
      .eq("token", token).maybeSingle();
    if (error) { console.error("client-request-form lookup failed:", error.message); return json({ error: "server_error" }, 500); }
    if (!data || data.revoked) return notFound();

    const { data: rows } = await supabase.from("client_request_form_answers").select("item_id, value, answered_at").eq("token", token);
    const answers: Record<string, { value: string; answeredAt: string }> = {};
    (rows || []).forEach((a: any) => { answers[a.item_id] = { value: a.value, answeredAt: a.answered_at }; });

    return json({ clientName: data.client_name, title: data.title, intro: data.intro, contactEmail: data.contact_email, items: data.items, answers });
  } catch (err: any) {
    console.error("client-request-form failed:", err.message);
    return json({ error: "server_error" }, 500);
  }
});
