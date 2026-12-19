// FUNCTION: usage-webhook  (Zapier task usage notice). All the logic is in _shared/zap-notifications.ts.
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { handleZapNotification } from "../_shared/zap-notifications.ts";

serve((req) => handleZapNotification(req, "usage_limit"));
