
// =====================================
// KONFIGURASI SUPABASE
// =====================================

// Project URL
const SUPABASE_URL = "https://ppjpxodpqtefymgkryhi.supabase.co";

// Publishable Key
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_Rv6o_eqtcrEyjaCuKipdmA_NiLJMFfV";

// Membuat koneksi ke Supabase
const { createClient } = window.supabase;

window.supabaseClient = createClient(
    SUPABASE_URL,
    SUPABASE_PUBLISHABLE_KEY
);

console.log("Supabase client berhasil dibuat");
