// ================================================================================================
// SHARED CODE FOR: off-webhook, on-webhook, usage-webhook (each is a thin function that calls handleZapNotification)
//
// WHAT IT DOES:   Handles two Zapier account notifications.
//
//   event "zap_off"      A Zap was turned off.
//       - Zap name begins with "OFF": finds that Zap's resource, puts "OFF" in front of its name (if it
//         is not already there), takes it off the flow map (out of every workflow) and archives it.
//       - Any other name: creates the task "Zap turned off: <Zap title>", assigned to the person set in
//         ZAP_TASK_ASSIGNEE, estimate 0.25 hours.
//   event "zap_created" A new Zap was made.
//       - Adds an empty Zap resource (its title, plus its Zapier link when sent) to the client's resource
//         library. It is NOT placed on the flow map. Also creates the task "New Zap Created: <Zap title>",
//         assigned the same way, estimate 0.5 hours. Both are saved together or not at all.
//   event "usage_limit"  The Zapier task usage limit was reached or is close.
//       - Creates the task "Zap usage limit reached", assigned the same way, estimate 0.25 hours.
//
// CALLED BY:      A Zapier Manager Zap ("Add Notification to Sphynx App" step, Webhooks by Zapier POST):
//                   off-webhook   -> zap_off
//                   on-webhook    -> zap_created
//                   usage-webhook -> usage_limit
//
// WHO CAN CALL:   Another system (Zapier, Make or Zoom) sending the header x-webhook-secret.
//                 Enforcement is switched on with WEBHOOK_ENFORCE=true; until then a call without it
//                 still works and is written to the log as UNAUTHENTICATED.
//
// READS/CHANGES:  Reads workspace_clients and workspace_masters (the team roster). Rewrites the matched
//                 project's project_data (a resource and the workflows, or a new task in clientTasks).
//                 The write only succeeds if nobody changed the project since it was read; it re-reads
//                 and tries again (3 times), then fails with an error rather than overwrite.
//
// NEEDS:          _shared/webhook-auth.ts, _shared/project-rules.ts. Function secrets:
//                   WEBHOOK_SECRET (and later WEBHOOK_ENFORCE=true)
//                   ZAP_TASK_ASSIGNEE     name on the team roster the tasks go to (default "Arielle Minicozzi")
//                   INTERNAL_PROJECT_ID   the project that holds tasks not tied to one client
//
// FAILURES:       Every failure returns a non-2xx status with an error code, so the Zap step shows as
//                 failed. Nothing reports success unless the change was saved.
// ================================================================================================

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { checkWebhookSecret } from "./webhook-auth.ts";
import { loadClientTeams } from "./project-rules.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-webhook-secret",
  "Content-Type": "application/json"
};

const TASK_HOURS = 0.25;
const NEW_ZAP_TASK_HOURS = 0.5;
const OPEN_STATUS = "Pending Sphynx Action"; // same as OPEN_STATUS in core/client-work-rules.js
const MAX_WRITE_TRIES = 3;

// Example payloads:
//
// Zap off:
// {
//   "title": "OFF Create Wealthbox Note",     // the Zap's name
//   "root_id": "231798906",                   // or zap_link: https://zapier.com/editor/231798906
//   "zap_link": "https://zapier.com/editor/231798906",
//   "client_id": "abc123",                    // or client_email / client_name; optional (see below)
// }
// Usage limit:
// {
//   "message": "You have used 100% of your monthly tasks",   // optional, goes in the task description
//   "account": "Sphynx Automation"                           // optional, added to the title
// }
//
// Which project: client_id, then client_email (Team tab), then client_name, same as the other webhooks.
// With none of those, a Zap is looked for by its root_id in every project. Still nothing: the task goes
// to INTERNAL_PROJECT_ID.

class HttpError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

function pick(body: any, ...keys: string[]) {
  for (const k of keys) {
    const v = body?.[k];
    if (v !== undefined && v !== null) {
      const s = typeof v === "string" ? v.trim() : v;
      if (s !== "") return s;
    }
  }
  return null;
}

const json = (status: number, payload: unknown) => new Response(JSON.stringify(payload), { status, headers: corsHeaders });
const uid = () => "id_" + Math.random().toString(36).slice(2, 10);
const stripBolt = (n: unknown) => String(n ?? "").replace(/^\s*(?:⚡\s*)?/, "").trim();
// "OFF Create Note", "OFF - Create Note", "OFF: x"; not "Office hours" or "OFFER sync"
const startsWithOff = (n: unknown) => /^OFF(?![A-Za-z0-9])/.test(stripBolt(n));

function rootIdOf(body: any): string | null {
  const direct = pick(body, "root_id", "rootId", "Root ID", "zap_id", "zapId");
  if (direct) return String(direct);
  const link = pick(body, "zap_link", "zapLink", "Zap Link", "external_url", "history_link");
  const m = link ? String(link).match(/(?:editor\/|root_id=)(\d+)/) : null;
  return m ? m[1] : null;
}

type ZapEvent = "zap_off" | "zap_created" | "usage_limit";

async function matchClientId(supabase: any, body: any): Promise<string | null> {
  const explicitId = pick(body, "client_id", "clientId", "project_id", "projectId");
  const email = pick(body, "client_email", "clientEmail", "email");
  const name = pick(body, "client_name", "clientName", "client");

  if (explicitId) {
    const { data, error } = await supabase.from("workspace_clients").select("id").eq("id", explicitId).maybeSingle();
    if (error) throw new Error(`Project lookup failed: ${error.message}`);
    if (data) return data.id;
  }
  if (email) {
    const target = String(email).trim().toLowerCase();
    const { data, error } = await loadClientTeams(supabase);
    if (error) throw new Error(`Team lookup failed: ${error.message}`);
    const hit = (data || []).find((c: any) => (c.team || []).some((m: any) => (m?.email || "").trim().toLowerCase() === target));
    if (hit) return hit.id;
  }
  if (name) {
    const n = String(name).toLowerCase();
    const { data, error } = await supabase.from("workspace_clients").select("id, meta");
    if (error) throw new Error(`Project lookup failed: ${error.message}`);
    const hit = (data || []).find((c: any) => {
      const cn = (c.meta?.name || "").toLowerCase();
      return cn && (cn.includes(n) || n.includes(cn));
    });
    if (hit) return hit.id;
  }
  return null;
}

// Which projects have a resource whose External Link contains this Zap id. The database does the filtering,
// so only the matching project ids come back, not every project.
async function clientIdsWithZap(supabase: any, rootId: string): Promise<string[]> {
  const { data, error } = await supabase
    .from("workspace_clients")
    .select("id")
    .filter("project_data->>localResources", "ilike", `%${rootId}%`);
  if (error) throw new Error(`Zap search across projects failed: ${error.message}`);
  return (data || []).map((r: any) => r.id);
}

function findZapResource(pd: any, rootId: string | null, zapTitle: string | null) {
  const list: any[] = pd.localResources || [];
  if (rootId) {
    const hit = list.find((r) => r?.externalUrl && String(r.externalUrl).includes(rootId));
    if (hit) return hit;
  }
  if (zapTitle) {
    // The Zap was renamed to start with OFF, so the card may still carry the old name.
    const bare = (s: unknown) => stripBolt(s).replace(/^OFF[\s:\-–—]*/, "").trim().toLowerCase();
    const want = bare(zapTitle);
    const same = list.filter((r) => r?.type === "Zap" && bare(r.name) === want);
    if (same.length === 1) return same[0];
  }
  return null;
}

// Reads the project, lets `change` edit its project_data, and saves only if the project is unchanged since the read.
async function updateProject(supabase: any, clientId: string, change: (pd: any) => any): Promise<any> {
  for (let attempt = 1; attempt <= MAX_WRITE_TRIES; attempt++) {
    const { data: row, error } = await supabase.from("workspace_clients").select("project_data, updated_at").eq("id", clientId).single();
    if (error) throw new Error(`Could not read the project: ${error.message}`);
    const pd = row.project_data || {};
    const result = change(pd);
    if (result && result.skipSave) return result;
    const { data: saved, error: upErr } = await supabase
      .from("workspace_clients")
      .update({ project_data: pd })
      .eq("id", clientId)
      .eq("updated_at", row.updated_at)
      .select("id");
    if (upErr) throw new Error(`Could not save the project: ${upErr.message}`);
    if (saved && saved.length === 1) return result;
    // Someone saved in between: read again and redo the change on the fresh copy.
  }
  throw new HttpError(409, "write_conflict", `The project kept changing while this was saving (${MAX_WRITE_TRIES} tries). Nothing was changed; run it again.`);
}

async function resolveAssignee(supabase: any): Promise<string> {
  const wanted = (Deno.env.get("ZAP_TASK_ASSIGNEE") || "Arielle Minicozzi").trim();
  const { data, error } = await supabase.from("workspace_masters").select("sphynx_team").eq("id", "main_state").maybeSingle();
  if (error) throw new Error(`Could not read the team roster: ${error.message}`);
  const hit = (data?.sphynx_team || []).find((m: any) => String(m?.name || "").trim().toLowerCase() === wanted.toLowerCase());
  if (!hit) throw new HttpError(500, "assignee_not_on_roster", `"${wanted}" is not on the Sphynx team roster. Set ZAP_TASK_ASSIGNEE to a name on it.`);
  return hit.name;
}

function addTask(pd: any, fields: { title: string; description: string; assignee: string; hours?: number }) {
  pd.clientTasks = pd.clientTasks || [];
  // A Zapier retry must not make a second task.
  const dupe = pd.clientTasks.find((t: any) => t && t.title === fields.title && t.createdBy === "automation" && !t.completedAt && !t.cancelledAt && t.status === OPEN_STATUS);
  if (dupe) return { skipSave: true, taskId: dupe.id, alreadyExisted: true };
  const now = new Date().toISOString();
  const task = {
    id: uid(), title: fields.title, name: fields.title, description: fields.description,
    status: OPEN_STATUS, assignee: fields.assignee, isClientTask: false,
    estimatedHours: fields.hours ?? TASK_HOURS, loggedHours: 0, parentTaskId: null, dueDate: now.slice(0, 10),
    links: [], createdBy: "automation", createdAt: now
  };
  pd.clientTasks.unshift(task);
  return { taskId: task.id, alreadyExisted: false };
}

async function createTask(supabase: any, clientId: string | null, fields: { title: string; description: string }) {
  const projectId = clientId || Deno.env.get("INTERNAL_PROJECT_ID") || "";
  if (!projectId) {
    throw new HttpError(422, "no_project", "No project matched and INTERNAL_PROJECT_ID is not set, so there is nowhere to put the task.");
  }
  if (!clientId) {
    const { data, error } = await supabase.from("workspace_clients").select("id").eq("id", projectId).maybeSingle();
    if (error) throw new Error(`Project lookup failed: ${error.message}`);
    if (!data) throw new HttpError(500, "internal_project_missing", `INTERNAL_PROJECT_ID "${projectId}" is not a project.`);
  }
  const assignee = await resolveAssignee(supabase);
  const result = await updateProject(supabase, projectId, (pd) => addTask(pd, { ...fields, assignee }));
  return { projectId, assignee, ...result };
}

async function handleZapOff(supabase: any, body: any) {
  const title = pick(body, "title", "Title", "zap_name", "zapName", "name");
  if (!title) throw new HttpError(400, "missing_title", "Missing required field: title (the Zap's name).");
  const zapTitle = String(title);
  const rootId = rootIdOf(body);
  const zapLink = pick(body, "zap_link", "zapLink", "Zap Link") || (rootId ? `https://zapier.com/editor/${rootId}` : null);

  let clientId = await matchClientId(supabase, body);

  if (!startsWithOff(zapTitle)) {
    if (!clientId && rootId) {
      const ids = await clientIdsWithZap(supabase, rootId);
      if (ids.length === 1) clientId = ids[0];
    }
    const task = await createTask(supabase, clientId, {
      title: `Zap turned off: ${zapTitle}`,
      description: `The Zap "${zapTitle}" was turned off and its name does not start with OFF.${zapLink ? `\nZap: ${zapLink}` : ""}\nIf it was turned off on purpose, rename it to start with OFF and it will be archived. If not, turn it back on.`
    });
    return json(200, { success: true, action: "task_created", ...task });
  }

  // Name begins with OFF: archive the resource.
  if (!clientId && rootId) {
    const ids = await clientIdsWithZap(supabase, rootId);
    if (ids.length > 1) throw new HttpError(409, "ambiguous_zap", `Zap ${rootId} appears in ${ids.length} projects. Pass client_id.`);
    if (ids.length === 1) clientId = ids[0];
  }
  if (!clientId) throw new HttpError(422, "no_client_match", "Couldn't find the project for this Zap. Pass client_id, client_email or client_name, or make sure a resource's External Link holds this Zap's id.");

  const result = await updateProject(supabase, clientId, (pd) => {
    const res = findZapResource(pd, rootId, zapTitle);
    if (!res) throw new HttpError(404, "resource_not_found", `No resource in this project matches Zap ${rootId || zapTitle}.`);
    const before = { name: res.name, archived: !!(res.isArchived || res.archived) };
    if (!startsWithOff(res.name)) res.name = `OFF ${stripBolt(res.name)}`;
    res.isArchived = true;
    res.archived = true; // the resource row reads either flag
    let removedFrom = 0;
    const places: { wf: string; index: number }[] = [];
    for (const w of pd.workflows || []) {
      const ids = w.resourceIds || [];
      const at = ids.findIndex((x: any) => String(x) === String(res.id));
      if (at !== -1) { places.push({ wf: String(w.id), index: at }); w.resourceIds = ids.filter((x: any) => String(x) !== String(res.id)); removedFrom++; }
    }
    // Remembered so unarchiving in the app puts it back where it was (core/archive-map-sync.js).
    if (places.length) res.archivedMapPlaces = places;
    return { resourceId: res.id, renamedFrom: before.name !== res.name ? before.name : null, name: res.name, wasArchived: before.archived, removedFromWorkflows: removedFrom };
  });
  return json(200, { success: true, action: "resource_archived", matchedClientId: clientId, ...result });
}

async function handleZapCreated(supabase: any, body: any) {
  const title = pick(body, "title", "Title", "zap_name", "zapName", "name");
  if (!title) throw new HttpError(400, "missing_title", "Missing required field: title (the Zap's name).");
  const zapTitle = String(title);
  const rootId = rootIdOf(body);
  const zapLink = pick(body, "zap_link", "zapLink", "Zap Link", "external_url") || (rootId ? `https://zapier.com/editor/${rootId}` : null);

  const clientId = await matchClientId(supabase, body);
  if (!clientId) throw new HttpError(422, "no_client_match", "Couldn't match this to a project. Pass client_id, client_email or client_name.");
  const assignee = await resolveAssignee(supabase);

  const result = await updateProject(supabase, clientId, (pd) => {
    // The shell: just the Zap's title (and its Zapier link, so errors and later notices can find it). Not on any workflow.
    pd.localResources = pd.localResources || [];
    const existing = pd.localResources.find((r: any) => r && (zapLink && r.externalUrl ? r.externalUrl === zapLink : stripBolt(r.name) === stripBolt(zapTitle)));
    let resourceId: string;
    if (existing) resourceId = existing.id;
    else {
      resourceId = uid();
      pd.localResources.push({ id: resourceId, name: zapTitle, type: "Zap", archetype: "Multi-Step", category: "Flows", visible: true, steps: [], ...(zapLink ? { externalUrl: zapLink } : {}) });
    }
    const task = addTask(pd, {
      title: `New Zap Created: ${zapTitle}`, assignee, hours: NEW_ZAP_TASK_HOURS,
      description: `A new Zap, "${zapTitle}", was created.${zapLink ? `\nZap: ${zapLink}` : ""}\nAn empty resource was added to the resource library (not on the flow map). Fill in its steps and place it when ready.`
    });
    if (existing && task.alreadyExisted) return { skipSave: true, resourceId, resourceAlreadyExisted: true, taskId: task.taskId, alreadyExisted: true };
    return { resourceId, resourceAlreadyExisted: !!existing, taskId: task.taskId, taskAlreadyExisted: task.alreadyExisted };
  });
  return json(200, { success: true, action: "resource_and_task_created", matchedClientId: clientId, assignee, ...result });
}

const num = (v: unknown) => { const n = Number(String(v ?? "").replace(/,/g, "")); return v !== null && v !== undefined && String(v).trim() !== "" && Number.isFinite(n) ? n : null; };
const fmtDay = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const pct1 = (n: number) => `${Math.round(n * 10) / 10}%`;

async function handleUsageLimit(supabase: any, body: any) {
  const limit = num(pick(body, "limit", "Limit"));
  const used = num(pick(body, "used", "count", "Count"));
  const pctRaw = num(pick(body, "percentage", "percent", "Percent"));
  const usedPct = pctRaw ?? (limit && used !== null ? (used / limit) * 100 : null);
  const remaining = pick(body, "remaining", "Remaining");
  const message = pick(body, "message", "Message");

  // How much of the billing cycle is left, from the cycle's start and end and the time of the notice.
  const startRaw = pick(body, "start", "start_period", "Start Period");
  const endRaw = pick(body, "end", "end_period", "End Period");
  let cycle: { leftPct: number; elapsedPct: number; start: Date; end: Date } | null = null;
  if (startRaw || endRaw) {
    const start = new Date(String(startRaw)), end = new Date(String(endRaw));
    if (!startRaw || !endRaw || isNaN(start.getTime()) || isNaN(end.getTime()) || end <= start) {
      throw new HttpError(400, "bad_billing_cycle", "start and end must both be valid dates, with end after start.");
    }
    const atRaw = pick(body, "occurred_at", "occurredAt");
    const at = atRaw ? new Date(String(atRaw)) : new Date();
    if (isNaN(at.getTime())) throw new HttpError(400, "bad_occurred_at", "occurred_at is not a valid date.");
    const elapsed = Math.min(1, Math.max(0, (at.getTime() - start.getTime()) / (end.getTime() - start.getTime())));
    cycle = { leftPct: (1 - elapsed) * 100, elapsedPct: elapsed * 100, start, end };
  }

  const lines: string[] = [];
  if (used !== null || limit !== null || usedPct !== null) {
    lines.push(`Used: ${used !== null ? used.toLocaleString("en-US") : "?"}${limit !== null ? ` of ${limit.toLocaleString("en-US")}` : ""} tasks${usedPct !== null ? ` (${pct1(usedPct)})` : ""}`);
  }
  if (cycle) {
    lines.push(`Billing cycle: ${fmtDay(cycle.start)} to ${fmtDay(cycle.end)}. ${remaining ? `${remaining} left, ` : ""}${pct1(cycle.leftPct)} of the cycle left (${pct1(cycle.elapsedPct)} gone)`);
    if (limit !== null && used !== null && cycle.elapsedPct >= 5) {
      const projected = Math.round(used / (cycle.elapsedPct / 100));
      lines.push(`At this pace: about ${projected.toLocaleString("en-US")} tasks by the end of the cycle (${pct1((projected / limit) * 100)} of the limit)`);
    }
  } else if (remaining) {
    lines.push(`Time left in the cycle: ${remaining}`);
  }
  if (message) lines.push(String(message));

  const clientId = await matchClientId(supabase, body);
  const title = used !== null && limit !== null
    ? `Zap usage limit: ${used.toLocaleString("en-US")} of ${limit.toLocaleString("en-US")} tasks used${usedPct !== null ? ` (${Math.round(usedPct)}%)` : ""}`
    : "Zap usage limit";
  const task = await createTask(supabase, clientId, {
    title,
    description: `${lines.join("\n")}${lines.length ? "\n\n" : ""}Check usage in Zapier, then upgrade the plan, pause heavy Zaps or turn on pay-per-task.`
  });
  return json(200, {
    success: true, action: "task_created", ...task,
    usage: { used, limit, usedPercent: usedPct, cycleLeftPercent: cycle ? Math.round(cycle.leftPct * 10) / 10 : null, cycleElapsedPercent: cycle ? Math.round(cycle.elapsedPct * 10) / 10 : null }
  });
}

export async function handleZapNotification(req: Request, forced: ZapEvent): Promise<Response> {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json(405, { error: "Use POST" });

  try {
    const hook = checkWebhookSecret(req, { secret: Deno.env.get("WEBHOOK_SECRET"), enforce: Deno.env.get("WEBHOOK_ENFORCE") }, "zap-notification-webhook:" + forced);
    if (!hook.ok) return json(hook.status, { error: hook.error, message: hook.message });

    let body: any;
    try { body = await req.json(); } catch { throw new HttpError(400, "bad_json", "Body must be valid JSON"); }

    const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const event = forced;
    if (event === "zap_off") return await handleZapOff(supabase, body);
    if (event === "zap_created") return await handleZapCreated(supabase, body);
    return await handleUsageLimit(supabase, body);
  } catch (err: any) {
    if (err instanceof HttpError) {
      console.error(`zap-notification-webhook ${err.code}:`, err.message);
      return json(err.status, { error: err.code, message: err.message });
    }
    console.error("zap-notification-webhook failed:", err.message);
    return json(500, { error: "server_error", message: err.message });
  }
}
