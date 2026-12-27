# WindMonitor — Sistem Pemantauan Kecepatan Angin Berbasis IoT

Dashboard web pemantauan kecepatan angin secara *real-time* yang dirancang untuk integrasi dengan mikrokontroler **ESP32** dan sensor **anemometer**. Data pengukuran dikirim secara berkala melalui Wi-Fi ke **Supabase Database** dan divisualisasikan pada antarmuka web responsif menggunakan **Chart.js**.

Proyek ini dikembangkan sebagai bagian dari penelitian skripsi di bidang Teknik Elektro.

🔗 **Live Demo:** [https://fahrima23.github.io/Wind-Monitor/](https://fahrima23.github.io/Wind-Monitor/)

---

## Fitur Utama

* **Beranda (Ringkasan Harian):** Menampilkan kecepatan angin saat ini, rata-rata, maksimum, dan minimum, lengkap dengan grafik pemantauan harian (`Per 10 Menit` & `Per Jam`), tabel pengukuran terbaru, dan badge **Skala Beaufort**.
* **Analisis Statistik:** Mendukung 3 mode penyaringan data untuk evaluasi tren jangka panjang:
  * **Per Jam** (Harian)
  * **Per Hari** (Bulanan)
  * **Per Bulan** (Tahunan)
* **Riwayat Data:** Pencarian data berdasarkan rentang tanggal, *pagination* yang dapat diatur, dan fitur **Ekspor CSV**.
* **Pemantauan Perangkat:** Menampilkan status koneksi node sensor (`AKTIF / MODE TIDUR` atau `NONAKTIF`), lokasi pemasangan, serta waktu penerimaan data terakhir.
* **Pengaturan & Preferensi:**
  * Konfigurasi identitas perangkat (`ID Perangkat`, nama, lokasi, deskripsi).
  * Pengaturan batas waktu nonaktif (*offline timeout*) dan **ambang batas peringatan angin kencang** dengan notifikasi banner otomatis.
  * Toggle satuan kecepatan angin (`m/s` ↔ `km/h`) dan interval *auto-refresh* yang tersimpan secara lokal di browser (`localStorage`).
  * Indikator status koneksi database, sinkronisasi terakhir, dan versi aplikasi.

---

## Arsitektur Sistem

```text
Sensor Anemometer ──▶ ESP32 (Wi-Fi, interval 5 menit / Deep Sleep) ──▶ Supabase Database ──▶ Web Dashboard (GitHub Pages)
