"use strict";

const { createClient } = require("@supabase/supabase-js");

const supabaseUrl = String(process.env.SUPABASE_URL || "").trim();
const supabaseSecretKey = String(process.env.SUPABASE_SECRET_KEY || "").trim();

const SUPABASE_BUCKET = "yamgiftet-files";

let supabaseStorage = null;

if (supabaseUrl && supabaseSecretKey) {
  supabaseStorage = createClient(supabaseUrl, supabaseSecretKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
      detectSessionInUrl: false
    }
  });
}

function requireSupabaseStorage() {
  if (!supabaseStorage) {
    throw new Error("SUPABASE_STORAGE_NOT_CONFIGURED");
  }

  return supabaseStorage;
}

module.exports = {
  supabaseStorage,
  SUPABASE_BUCKET,
  requireSupabaseStorage
};
