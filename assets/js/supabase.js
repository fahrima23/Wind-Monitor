
// =====================================
// KONFIGURASI SUPABASE
// =====================================

// Project URL
const SUPABASE_URL = "https://ppjpxodpqtefymgkryhi.supabase.co";

// Publishable Key (khusus sisi klien untuk operasi baca/SELECT sesuai RLS; jangan simpan service_role/secret key di sini)
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_Rv6o_eqtcrEyjaCuKipdmA_NiLJMFfV";

// Membuat koneksi ke Supabase dengan guard jika pustaka gagal dimuat
if (window.supabase && typeof window.supabase.createClient === "function") {
    const { createClient } = window.supabase;
    window.supabaseClient = createClient(
        SUPABASE_URL,
        SUPABASE_PUBLISHABLE_KEY
    );
} else {
    window.supabaseClient = null;
    console.error("Pustaka Supabase gagal dimuat. Pastikan assets/js/supabase.min.js tersedia.");
}
