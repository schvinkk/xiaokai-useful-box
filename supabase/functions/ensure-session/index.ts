import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.49.1";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: cors });
  }
  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "method not allowed" }), {
      status: 405,
      headers: { ...cors, "Content-Type": "application/json" },
    });
  }

  try {
    const url = Deno.env.get("SUPABASE_URL")!;
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
    const admin = createClient(url, serviceKey);
    const body = await req.json().catch(() => ({} as Record<string, unknown>));

    if (typeof body.refresh_token === "string" && body.refresh_token) {
      const userClient = createClient(url, anonKey);
      const { data, error } = await userClient.auth.refreshSession({
        refresh_token: body.refresh_token,
      });
      if (!error && data.session) {
        return Response.json(
          {
            access_token: data.session.access_token,
            refresh_token: data.session.refresh_token,
            user_id: data.session.user.id,
            reused: true,
          },
          { headers: { ...cors, "Content-Type": "application/json" } },
        );
      }
    }

    if (typeof body.access_token === "string" && body.access_token) {
      const userClient = createClient(url, anonKey, {
        global: { headers: { Authorization: `Bearer ${body.access_token}` } },
      });
      const { data: userData, error: userErr } = await userClient.auth.getUser();
      if (!userErr && userData.user) {
        return Response.json(
          {
            access_token: body.access_token,
            refresh_token: body.refresh_token || null,
            user_id: userData.user.id,
            reused: true,
          },
          { headers: { ...cors, "Content-Type": "application/json" } },
        );
      }
    }

    const email = `device-${crypto.randomUUID()}@xiangzhen.local`;
    const password = `${crypto.randomUUID()}${crypto.randomUUID()}`;
    const displayName =
      typeof body.display_name === "string" && body.display_name.trim()
        ? body.display_name.trim().slice(0, 20)
        : "村民";

    const { error: cErr } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { kind: "device", display_name: displayName },
    });
    if (cErr) throw cErr;

    const { data: signed, error: sErr } = await admin.auth.signInWithPassword({
      email,
      password,
    });
    if (sErr || !signed.session || !signed.user) {
      throw sErr || new Error("sign-in failed");
    }

    await admin.from("profiles").upsert({
      id: signed.user.id,
      display_name: displayName,
      updated_at: new Date().toISOString(),
    });

    return Response.json(
      {
        access_token: signed.session.access_token,
        refresh_token: signed.session.refresh_token,
        user_id: signed.user.id,
        reused: false,
      },
      { headers: { ...cors, "Content-Type": "application/json" } },
    );
  } catch (e) {
    const message = e && typeof e === "object" && "message" in e ? String((e as { message: unknown }).message) : String(e);
    return Response.json(
      { error: message },
      { status: 400, headers: { ...cors, "Content-Type": "application/json" } },
    );
  }
});
