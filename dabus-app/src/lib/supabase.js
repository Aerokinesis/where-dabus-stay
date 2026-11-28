import { createClient } from "@supabase/supabase-js";

// Browser Supabase client — used ONLY by the /admin editor page. The public
// app never talks to Supabase directly; it reads announcements through
// Express (/api/announcements) so the main bundle keeps one API origin.
//
// The anon key is safe to ship: row-level security (supabase/0001_*.sql)
// decides what each signed-in user may do.
const url = import.meta.env.VITE_SUPABASE_URL;
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

export const supabaseConfigured = Boolean(url && anonKey);

// Invite and password-reset emails link here with the result in the URL hash
// ("#access_token=…&type=invite", or "#error_code=otp_expired&…"). Supabase
// reads and clears that hash while it starts up, before the page can listen
// for it, so note what kind of link this was first.
//   type   "invite" | "recovery" | null
//   error  a readable message when the link was expired / already used
const readAuthLink = () => {
  if (typeof window === "undefined" || !window.location.hash) return { type: null, error: null };
  const params = new URLSearchParams(window.location.hash.slice(1));
  if (params.get("error_code") || params.get("error")) {
    const expired = /expired|invalid/i.test(`${params.get("error_code")} ${params.get("error_description")}`);
    return {
      type: null,
      error: expired
        ? "That link has expired or was already used. Ask for a new one below."
        : params.get("error_description") || "That sign-in link didn't work.",
    };
  }
  const type = params.get("type");
  return { type: params.get("access_token") && (type === "invite" || type === "recovery") ? type : null, error: null };
};

export const authLink = readAuthLink();

export const supabase = supabaseConfigured ? createClient(url, anonKey) : null;
