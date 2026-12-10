import { createClient } from "npm:@supabase/supabase-js@2";

const appUrl = "https://zeroissues.co.nz/invoicing/";
const headers = {
  "Access-Control-Allow-Origin": new URL(appUrl).origin,
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info, x-retry-count",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
};

function reply(body: object, status = 200) {
  return new Response(JSON.stringify(body), { status, headers });
}

function env(name: string) {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`Missing configuration: ${name}`);
  return value;
}

async function stripe<T>(
  path: string,
  fields?: Record<string, string>,
  idempotencyKey?: string,
): Promise<T> {
  const stripeHeaders = new Headers({
    Authorization: `Bearer ${env("STRIPE_SECRET_KEY")}`,
  });
  if (idempotencyKey) stripeHeaders.set("Idempotency-Key", idempotencyKey);

  const response = await fetch(`https://api.stripe.com/v1/${path}`, {
    method: fields ? "POST" : "GET",
    headers: stripeHeaders,
    body: fields ? new URLSearchParams(fields) : undefined,
  });

  if (!response.ok) {
    const error = await response.json().catch(() => null);
    console.error("Stripe request failed", response.status, error?.error?.code);
    throw new Error("Stripe request failed");
  }
  return await response.json() as T;
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers });
  }
  if (request.method !== "POST") return reply({ error: "Method not allowed" }, 405);

  try {
    const token = request.headers.get("Authorization")?.match(/^Bearer (.+)$/i)?.[1];
    if (!token) return reply({ error: "Sign in again to continue" }, 401);

    const supabase = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: { user }, error: authError } = await supabase.auth.getUser(token);
    if (authError || !user) return reply({ error: "Sign in again to continue" }, 401);

    const body = await request.json().catch(() => null);
    const action = body?.action;
    if (action !== "status" && action !== "checkout" && action !== "portal") {
      return reply({ error: "Unknown billing action" }, 400);
    }

    const price = env("STRIPE_PRICE_ID");
    const lookup = await supabase
      .from("invoicing_stripe_access")
      .select("stripe_customer_id")
      .eq("user_id", user.id)
      .maybeSingle();
    if (lookup.error) throw new Error(lookup.error.message);

    let customer = lookup.data?.stripe_customer_id;
    if (!customer && action === "checkout") {
      const created = await stripe<{ id: string }>("customers", {
        "metadata[supabase_user_id]": user.id,
      }, `zero-issues-customer-${user.id}`);
      customer = created.id;

      const saved = await supabase.from("invoicing_stripe_access").upsert({
        user_id: user.id,
        stripe_customer_id: customer,
      }, { onConflict: "user_id" });
      if (saved.error) throw new Error(saved.error.message);
    }
    if (!customer) return reply({ active: false, canManage: false });

    const params = new URLSearchParams({
      customer,
      price,
      status: "active",
      limit: "1",
    });
    const subscriptions = await stripe<{ data: { id: string }[] }>(
      `subscriptions?${params}`,
    );
    const active = subscriptions.data.length > 0;
    const access = await supabase.from("invoicing_stripe_access").update({
      access_until: active ? new Date(Date.now() + 5 * 60_000).toISOString() : null,
    }).eq("user_id", user.id);
    if (access.error) throw new Error(access.error.message);

    if (action === "portal") {
      const session = await stripe<{ url: string }>("billing_portal/sessions", {
        customer,
        return_url: appUrl,
      });
      return reply({ url: session.url });
    }
    if (action === "status" || active) return reply({ active, canManage: active });

    // Reuse an open Checkout session so a retry can resume the same checkout.
    const openParams = new URLSearchParams({ customer, status: "open", limit: "100" });
    const sessions = await stripe<{
      data: { mode: string; url: string | null; metadata: Record<string, string> }[];
    }>(`checkout/sessions?${openParams}`);
    const existing = sessions.data.find((session) =>
      session.mode === "subscription" && session.url && session.metadata?.price_id === price
    );
    if (existing?.url) return reply({ url: existing.url });

    const session = await stripe<{ url: string }>("checkout/sessions", {
      mode: "subscription",
      customer,
      client_reference_id: user.id,
      "metadata[price_id]": price,
      "line_items[0][price]": price,
      "line_items[0][quantity]": "1",
      success_url: appUrl,
      cancel_url: appUrl,
    }, `zero-issues-checkout-${customer}-${price}-${Math.floor(Date.now() / 60_000)}`);

    return reply({ url: session.url });
  } catch (error) {
    console.error("Invoicing billing:", error instanceof Error ? error.message : "Unknown error");
    return reply({ error: "Billing is unavailable. Please try again." }, 500);
  }
});
