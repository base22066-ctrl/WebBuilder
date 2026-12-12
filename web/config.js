// Sage settings. These two Supabase values are public (they are meant to be
// in the browser); the AI key is NOT here, it is a secret in Supabase.
//
// Leave supabaseUrl empty to run in demo mode: no sign in, chats saved in this
// browser only, and sample replies instead of the real AI.
//
// When the site is published by the GitHub workflow, this file is rewritten
// from the repository variables SUPABASE_URL, SUPABASE_ANON_KEY and APP_NAME.
window.SAGE_CONFIG = {
  appName: "Sage",
  supabaseUrl: "",      // e.g. "https://abcdefghijkl.supabase.co"
  supabaseAnonKey: "",  // the project's anon or publishable key
};
