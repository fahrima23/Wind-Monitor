
```markdown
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

```

### Strategi Pengiriman Data

Interval pengiriman data ditetapkan setiap **5 menit** (dikombinasikan dengan rencana mode *deep sleep* pada ESP32) untuk:

* Menghemat konsumsi daya pada node sensor di lapangan.
* Menjaga efisiensi kapasitas database (288 baris/hari per perangkat dibandingkan 17.280 baris/hari pada interval 5 detik).

---

## Teknologi yang Digunakan

* **Frontend:** HTML5, CSS3, JavaScript (Vanilla)
* **Visualisasi Grafik:** Chart.js
* **Backend & Database:** Supabase (PostgreSQL, fungsi RPC, dan *Row Level Security* / RLS)
* **Hosting:** GitHub Pages
* **Perangkat Keras *(Tahap Pengembangan Berikutnya)*:** ESP32 & Sensor Anemometer

---

## Struktur Proyek

```text
Wind-Monitor/
├── assets/
│   ├── css/          # Styling dashboard responsif
│   └── js/           # Logika aplikasi & integrasi Supabase
├── index.html        # Halaman utama dashboard
└── README.md         # Dokumentasi repository

```

---

## Status Pengembangan

* [x] Perancangan database Supabase & aturan keamanan RLS
* [x] Pengembangan dashboard web responsif (Beranda, Analisis, Riwayat Data, Perangkat, Pengaturan)
* [x] Pengujian tampilan & filter dengan data simulasi 30 hari (interval 5 menit)
* [x] Publikasi *live demo* melalui GitHub Pages
* [ ] Perakitan perangkat keras & pemrograman *firmware* ESP32
* [ ] Pengujian lapangan & pengambilan data pengukuran aktual

---

## Lisensi & Catatan

Proyek ini dibuat untuk keperluan penelitian dan pengembangan akademik. Data yang ditampilkan pada versi prototipe saat ini merupakan data simulasi untuk keperluan pengujian fungsional dashboard sebelum perangkat keras dipasang di lapangan.

```

---


```
