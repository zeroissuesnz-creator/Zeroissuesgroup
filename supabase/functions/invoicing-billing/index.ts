import { createClient } from "npm:@supabase/supabase-js@2";

const appUrl = "https://zeroissues.co.nz/invoicing/";
const headers = {
  "Access-Control-Allow-Origin": new URL(appUrl).origin,
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info, x-retry-count, traceparent, tracestate, baggage",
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

function adminKey(): string {
  const keys = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}");
  return keys.default || env("SUPABASE_SERVICE_ROLE_KEY");
}

async function verifyCheckoutPrice(price: string) {
  const result = await stripe<{
    active: boolean;
    livemode: boolean;
    currency: string;
    unit_amount: number;
    recurring: { interval: string; interval_count: number; usage_type: string } | null;
  }>(`prices/${encodeURIComponent(price)}`);
  if (!result.active || !result.livemode || result.currency !== "nzd" ||
      result.unit_amount !== 499 || result.recurring?.interval !== "month" ||
      result.recurring.interval_count !== 1 || result.recurring.usage_type !== "licensed") {
    throw new Error("The billing price must be an active live NZD 4.99 monthly price");
  }
}

function savedStripeServerKey(): string {
  const raw = Deno.env.get("STRIPE_SECRET_KEY") ?? Deno.env.get("stripe") ?? "";
  const trimmed = raw.trim();
  return trimmed.replace(/^(["'])(.*)\1$/, "$2").trim();
}

function stripeKeyIssue(key: string): string | null {
  if (!key) return "missing";
  if (/^pk_/.test(key)) return "publishable key";
  if (/^(sk|rk)_test_/.test(key)) return "test or sandbox key";
  if (key.startsWith("whsec_")) return "webhook signing secret";
  if (key.startsWith("price_")) return "price ID";
  if (!/^(sk|rk)_live_[A-Za-z0-9_-]+$/.test(key)) return "unrecognized key format";
  return null;
}

const stripeConfigIssue = stripeKeyIssue(savedStripeServerKey());
if (stripeConfigIssue) console.warn("Checkout configuration:", stripeConfigIssue);

function stripeServerKey(): string {
  const key = savedStripeServerKey();
  const issue = stripeKeyIssue(key);
  if (issue) throw new Error("Invalid live Stripe server key: " + issue);
  return key;
}

async function stripe<T>(
  path: string,
  fields?: Record<string, string>,
  idempotencyKey?: string,
): Promise<T> {
  const stripeHeaders = new Headers({
    Authorization: `Bearer ${stripeServerKey()}`,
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

    const supabase = createClient(env("SUPABASE_URL"), adminKey(), {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: { user }, error: authError } = await supabase.auth.getUser(token);
    if (authError || !user) return reply({ error: "Sign in again to continue" }, 401);

    const body = await request.json().catch(() => null);
    const action = body?.action;
    if (action !== "status" && action !== "checkout" && action !== "portal") {
      return reply({ error: "Unknown billing action" }, 400);
    }

    const lookup = await supabase
      .from("invoicing_stripe_access")
      .select("stripe_customer_id")
      .eq("user_id", user.id)
      .maybeSingle();
    if (lookup.error) throw new Error(lookup.error.message);

    let customer = lookup.data?.stripe_customer_id;
    if (!customer && action !== "checkout") return reply({ active: false, canManage: false });
    const price = Deno.env.get("STRIPE_PRICE_ID") || env("STRIPE_INVOICING_PRICE_ID");
    if (action === "checkout") await verifyCheckoutPrice(price);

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
      status: "all",
      limit: "100",
    });
    const subscriptions = await stripe<{ data: { status: string }[]; has_more: boolean }>(
      `subscriptions?${params}`,
    );
    const active = subscriptions.data.some(({ status }) => status === "active" || status === "trialing");
    const canManage = active || subscriptions.has_more || subscriptions.data.some(({ status }) =>
      ["incomplete", "past_due", "unpaid", "paused"].includes(status)
    );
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
    if (action === "status" || canManage) return reply({ active, canManage });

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
