// FUNCTION: on-webhook  (a new Zap was made / turned on). All the logic is in _shared/zap-notifications.ts.
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { handleZapNotification } from "../_shared/zap-notifications.ts";

serve((req) => handleZapNotification(req, "zap_created"));
