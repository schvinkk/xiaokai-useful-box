import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.49.1";

// DSH Model Gateway resale proxy (public entry).
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-api-key, content-type, anthropic-version",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

// Route models to the provider configured for that model family.
// DSH is kept for the account-backed DeepSeek models; the default route uses NVIDIA.
const DSH_BASE = (Deno.env.get("DSH_BASE_URL") || "https://gateway.xiaokai-useful-box.us.ci/v1").replace(/\/+$/, "");
const DSH_KEY = Deno.env.get("DSH_API_KEY") || "";
const NVIDIA_BASE = "https://integrate.api.nvidia.com/v1";
const NVIDIA_KEY = Deno.env.get("NVIDIA_API_KEY") || "";
const AMD_BASE = "https://developer.amd.com.cn/radeon/api/v1";
const AMD_KEY = Deno.env.get("AMD_API_KEY") || "";
const AMD_MODELS = ["DeepSeek-V4.1-Flash","DeepSeek-V4-Flash","GLM-5.3-Flash","Hy4-flash","MiMo-V2.6-Flash","MiniCPM5-2B","MiniCPM-V-4.7-1B","MiniCPM-V-4.7-35B-A3B","Qwen3.8-27B","Qwen3.8-Flash-Next","Qwen4-35B-A3B"];
const PRICE_PER_REQUEST = 0.001;
const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SB_SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

function sha256(s: string): Promise<string> {
  const d = new TextEncoder().encode(s);
  return crypto.subtle.digest("SHA-256", d).then((b) =>
    Array.from(new Uint8Array(b)).map((x) => x.toString(16).padStart(2, "0")).join(""));
}
function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const requestPath = new URL(req.url).pathname;
  if (req.method === "GET" && requestPath.endsWith("/health")) {
    const probe = async (name: string, base: string, key: string) => {
      if (!key) return {name,configured:false,reachable:false};
      try {
        const response = await fetch(base + "/models", {
          method:"GET",headers:{authorization:"Bearer " + key},
          redirect:"manual",signal:AbortSignal.timeout(7000)
        });
        return {name,configured:true,reachable:response.ok,status:response.status};
      } catch (error) {
        const errorType = error instanceof Error ? error.name : "UnknownError";
        const causeCode = (error as any)?.cause?.code;
        const code = typeof causeCode === "string" && /^[A-Z0-9_]{1,40}$/.test(causeCode) ? causeCode : "NETWORK_ERROR";
        return {name,configured:true,reachable:false,error_type:errorType,error_code:code};
      }
    };
    const [nvidia,amd,dsh] = await Promise.all([
      probe("nvidia",NVIDIA_BASE,NVIDIA_KEY),
      probe("amd",AMD_BASE,AMD_KEY),
      probe("dsh",DSH_BASE,DSH_KEY)
    ]);
    const ok = nvidia.reachable || amd.reachable;
    return json({ok,upstreams:[nvidia,amd,dsh],default_provider:"nvidia"},ok?200:503);
  }
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  const endpoint = requestPath.split("/").pop() || "chat/completions";
  const targetPath = endpoint === "messages" ? "messages" : "chat/completions";

  const auth = req.headers.get("authorization") || "";
  const bearer = /^Bearer\s+(.+)$/i.exec(auth)?.[1];
  const userKey = bearer || req.headers.get("x-api-key") || "";
  if (!userKey.startsWith("sk_proxy_")) return json({ error: "invalid api key" }, 401);

  const db = createClient(SB_URL, SB_SERVICE, { auth: { persistSession: false } });
  const keyHash = await sha256(userKey);

  const { data: k } = await db.from("llm_api_keys")
    .select("id, user_id, is_active, expires_at").eq("key_hash", keyHash).maybeSingle();
  if (!k) return json({ error: "invalid api key" }, 401);
  if (!k.is_active) return json({ error: "key disabled" }, 403);
  if (k.expires_at && new Date(k.expires_at).getTime() < Date.now()) return json({ error: "key expired" }, 403);

  const { data: u } = await db.from("llm_users")
    .select("id, is_active, balance").eq("id", k.user_id).maybeSingle();
  if (!u || !u.is_active) return json({ error: "user disabled" }, 403);
  if (Number(u.balance) < PRICE_PER_REQUEST) return json({ error: "insufficient balance" }, 402);

  const body = await req.text();
  let requestedModel = "nvidia/nemotron-3.5-lightning-30b-a3b";
  try { requestedModel = String(JSON.parse(body).model || requestedModel); } catch {}
  const provider = requestedModel.startsWith("deepseek-account/")
    ? {name:"dsh",base:DSH_BASE,key:DSH_KEY}
    : AMD_MODELS.includes(requestedModel)
      ? {name:"amd",base:AMD_BASE,key:AMD_KEY}
      : {name:"nvidia",base:NVIDIA_BASE,key:NVIDIA_KEY};
  if (!provider.key) return json({error:"provider_not_configured",provider:provider.name},503);
  const upstreamHeaders: Record<string, string> = {
    "Content-Type": req.headers.get("content-type") || "application/json",
    "Authorization": "Bearer " + provider.key,
    "X-Gateway-Source": "public",
    "X-Caller-Id": String(k.id),
  };
  const v = req.headers.get("anthropic-version");
  if (v) upstreamHeaders["anthropic-version"] = v;

  let resp: Response;
  try {
    resp = await fetch(provider.base + "/" + targetPath, { method: "POST", headers: upstreamHeaders, body });
  } catch (e) {
    return json({ error: "upstream unreachable", detail: String(e) }, 502);
  }

  if (resp.ok) {
    let promptTokens = 0, completionTokens = 0, totalTokens = 0, model = "unknown";
    try {
      const r = JSON.parse(await resp.clone().text());
      model = String(r.model || JSON.parse(body).model || "unknown");
      const usage = r.usage || {};
      promptTokens = Number(usage.prompt_tokens ?? usage.input_tokens ?? 0);
      completionTokens = Number(usage.completion_tokens ?? usage.output_tokens ?? 0);
      totalTokens = Number(usage.total_tokens ?? (promptTokens + completionTokens));
    } catch { /* stream */ }
    try {
      await db.from("llm_usage_logs").insert({
        user_id: u.id, api_key_id: k.id, model, endpoint: "/" + targetPath,
        prompt_tokens: promptTokens, completion_tokens: completionTokens,
        total_tokens: totalTokens, cost: PRICE_PER_REQUEST,
        ip_address: req.headers.get("cf-connecting-ip") || null,
      });
      await db.from("llm_users").update({ balance: Number(u.balance) - PRICE_PER_REQUEST }).eq("id", u.id);
      await db.from("llm_api_keys").update({ last_used: new Date().toISOString() }).eq("id", k.id);
    } catch (e) { console.error("meter error", String(e)); }
  }

  const out = new Headers(cors);
  const ct = resp.headers.get("content-type");
  if (ct) out.set("Content-Type", ct);
  return new Response(resp.body, { status: resp.status, headers: out });
});
