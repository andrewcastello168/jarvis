# JARVIS V2 review

## Baseline at 24db1a6

| Area | Existing behavior | V2 work |
|---|---|---|
| Mobile | Four Expo tabs, voice, shared UI, inline theme buttons, duplicate plugin entries | Dedicated appearance page, focused settings and one integrations entry |
| Onboarding | Three steps, alias dictionary, private recommendations, cached chips, selectable minute and IANA zone. Empty selection accepted. Optional external processing switches on steps 1 and 2 | Private optional signals, explicit selection, privacy settings outside onboarding, fixed initial zone, editable schedule |
| Radar and briefing | Shared catalog, watchlists, durable coverage, fallback feed, saved IDs, local dates, per-day uniqueness, manual refresh | Compact mixed preparation state, native refresh, clarify timing and data sources |
| Lapse | Plugin registry, scoped execution, encrypted results, synthetic adapter only. No delegated OAuth implementation in this checkout or verified upstream contract | Guarded read-only client, owner availability and observed readiness, separate user authorization. Keep live mode unavailable until upstream matches |
| Admin | Separate Web, shared auth, protected CLI owner, role guard, quota ledger, configurable routing, feed validation and audits | Integration controls, transactional merge, observed tests, usage detail and human-readable audit |
| Scheduling | Signed Cron, local schedulers, leases and per-item retries. Synchronous admin dispatch and mixed last-run reporting | Durable requests, automatic evidence and backlog separate from manual history |
| Storage | Knex 1–15, migration role separate from runtime. Existing article retention defaults to 7 days with reference guards | Additive upgrade. Keep retention pending storage review. No production access |

## Hasil implementasi untuk Andrew

Branch lokal `feat/jarvis-v2` melanjutkan `24db1a6`. Acuannya kontrak dan kedua HTML V2, instruksi yang diketik di chat, serta contoh halaman Appearance. Pengujian memakai PostgreSQL lokal terisolasi. Tidak ada perubahan pada Supabase, akun, kunci, data atau jadwal produksi.

### Perubahan dan kompatibilitas

- **Mobile** tetap memakai Expo Router, komponen bersama, Manrope dan empat tab. Lihat `apps/mobile/src/screens/entry.tsx`, `profile-fields.tsx` dan `channels.tsx` untuk tiga langkah, pilihan manual, status terpilih, dan cache per draf. Perubahan latar belakang memperbarui saran dan mempertahankan pilihan pengguna. Minat tambahan tidak membuat langganan.
- **Settings** di `settings.tsx`, `notification-settings.tsx`, `ai.tsx`, `plugins.tsx`, `ui.tsx` dan `theme.ts` memisahkan tema, jadwal, push dan satu menu Integrations. Appearance mengikuti screenshot. Pilih System, Light atau Dark. Akun menyediakan keluar, keluar dari semua perangkat dan hapus akun dengan konfirmasi sandi. Akses kunci pribadi bergantung pada izin akun dan kebijakan global. Chat, memori, riwayat, kontrol suara dan orb tetap ada.
- **Radar** di `radar.tsx` dan `radar-personal.tsx` membaca artikel tersimpan sebelum pemeringkatan berikutnya, menampilkan sumber dan waktu, lalu ringkasan topik yang belum siap. Tarik untuk menyegarkan di native. Explore mencari katalog penuh. Saved tetap memakai ID artikel. Pemrosesan ulang memakai jeda dan kunci pekerjaan yang sama. Tidak ada jaminan semua topik akan mempunyai artikel.
- **API** di `apps/api/src/personal.ts`, `personalization/`, `topics/` dan `schemas.ts` menggunakan profil, kamus, alias, watchlist dan antrean yang ada. Rekomendasi terstruktur dan penyelesaian onboarding menerima `otherInterests`. `GET /profile` juga memberikan `backgroundName` bila dikenal. `POST /channels/onboarding/complete` dengan draf V2 memerlukan minimal satu pilihan. Bentuk lama tanpa payload masih bisa dipakai klien lama. Penyelesaian bersifat transaksional. Profil yang sudah selesai tidak direset. Rekomendasi yang hanya tampil tidak menulis topik permanen.
- **Privasi** tetap berlaku. Pengguna tanpa izin AI mendapat rekomendasi lokal. Pencocokan sumber lokal boleh berjalan untuk kanal publik tanpa penolakan eksplisit. Pencarian eksternal memerlukan consent pelanggan aktif melalui Settings → Privacy and security → Allow external topic searches dan konfigurasi provider. Topik baru bisa tetap kosong hingga ada sumber, izin, atau kurasi operator. Label pribadi lama tetap berada di jalur privat.
- **Briefing** memakai `proactive/` dan `screens/proactive.tsx`. `PATCH /preferences` menerima `deliveryZone` dan `notifications.briefingTime` dalam satu transaksi. Pengaturan briefing yang sebelumnya tersimpan dipertahankan. Draf baru memakai 07.00 sesuai kebijakan awal dan zona perangkat. Zona yang dipilih tetap sampai diubah. Jam aktual dan jam yang dituju disimpan terpisah. Riwayat tetap tersedia ketika otomatisasi dimatikan. Artikel asli, insight berbukti dan konteks Lapse berizin dapat tampil terpisah. Hasil kosong dan gagal dibedakan.
- **Lapse** di `plugins/oauth.ts`, `service.ts`, `controller.ts` dan `discovery/http.ts` menggunakan registry, izin dan penyimpanan terenkripsi yang ada. Tersedia klien OAuth PKCE baca saja, callback `GET /plugins/lapse/callback`, izin briefing terpisah dan Disconnect. Dukungan server Lapse belum terbukti. Simulasi terbatas pada lingkungan pengujian. Lihat [kontrak Lapse](LAPSE_INTEGRATION.md). Pengingat, perubahan data, dan notifikasi per kedaluwarsa tetap dikelola Lapse.
- **Admin** di `apps/admin/src/` memakai API NestJS yang sama. `apps/api/src/admin/` menambah status hasil pengujian provider dan model efektif per fitur, metrik dan biaya dari ledger, riwayat akses, serta `GET /admin/integrations`, `PUT /admin/integrations/lapse` dan `POST /admin/integrations/lapse/test`. Hanya owner bisa mengubah atau menguji integrasi global. Aksi pengelolaan akun mencatat nilai aman sebelum dan sesudah. Penolakan dan konflik di dalam transaksi admin menyimpan status tanpa isi permintaan.
- **Topik** memakai `POST /admin/topics/merge` dua kali. Kirim `from` dan `into` untuk meninjau dampak, lalu sertakan `digest` untuk menyetujui. Perubahan bersamaan membatalkan tinjauan lama. Alias, relasi sumber, langganan dan referensi pencarian pindah dalam transaksi. Label artikel asli dan ID artikel, bookmark, serta briefing tetap. Operator harus menilai kesamaan makna. Aturan teknis tidak menjamin dua topik semakna.
- **Jadwal** di `internal/schedules.ts`, `internal/jobs.ts` dan `ops/supabase/cron.sql` memakai enam jadwal yang sudah ada. `POST /admin/jobs/:name/run` sekarang mengembalikan ID permintaan antrean. Permintaan yang sama digabung, hak operator diperiksa lagi dan pekerjaan menunggu siklus worker. Kesalahan eksekusi dapat dicoba sampai tiga kali dengan jeda 1 dan 2 menit. Status parsial mengikuti retry masing-masing item. Hanya eksekusi otomatis memperbarui heartbeat dan waktu sukses otomatis. UI menandai antrean yang tumbuh pada tiga sampel otomatis berturut-turut. Hitungan antrean dibatasi 1.001.
- **Migrasi** baru `apps/api/migrations/202612220016_v2.cjs` menambah dua kolom profil, trigger pencocokan kamus, tabel challenge OAuth berumur pendek, hasil tes provider dan plugin, serta kolom permintaan manual, retry dan heartbeat. Tabel challenge bersifat persisten dengan masa berlaku lima menit. Nilai latar belakang lama tidak ditimpa. Kunci kamus terisi saat pekerjaan disimpan atau diperbarui. Tidak ada basis data, model langganan, sistem login atau scheduler kedua.

### Uji penerimaan

Hasil berikut berlaku untuk lingkungan lokal. “Sebagian” berarti ada komponen eksternal atau perangkat yang belum diuji. Rujukan tes berada di `apps/api/test/` dan `ops/tests/interfaces.cjs`.

| ID | Status | Bukti dan cakupan |
|---|---|---|
| M01 | Lulus lokal | Pendaftaran melewati tiga layar. Sesi yang dimuat kembali langsung membuka Radar. Suite personalisasi juga menguji upgrade data lama. |
| M02 | Lulus lokal | Student dan Working, CS, soft eng, SWE, salah ketik, teks manual, minat tambahan serta FK kamus. |
| M03 | Lulus lokal | Saran DB tetap berfungsi saat AI tidak diizinkan, respons tidak valid, atau kuota habis. |
| M04 | Lulus lokal | Dua permintaan untuk dua batch walaupun bolak-balik. Tambah/hapus topik, cache, deduplikasi, kuota dan cap follow diuji. |
| M05 | Lulus lokal | Back mempertahankan pilihan. Tes API mencakup perubahan profil, rollback data invalid, submit serentak dan satu pekerjaan bersama. |
| M06 | Lulus lokal | Menit 13, zona New York dan Jakarta, batal, simpan ulang 08.45, reload dan briefing off. |
| M07 | Lulus lokal | Artikel tampil sesudah Follow. Dua akun memakai identitas topik dan pekerjaan yang sama. |
| M08 | Lulus lokal | Saved, hapus bookmark, hasil kosong, validasi manual, gagal dan retry. Di browser 390 px, artikel tetap tampil di Saved setelah unfollow. |
| M09 | Sebagian | Transport OAuth uji mencakup penolakan, replay, callback serentak, rotasi, pencabutan dan disable. Belum memakai akun Lapse asli. |
| M10 | Lulus lokal | Uji berizin dengan data Lapse sintetis, artikel saja, gabungan, tidak ada pembaruan, rentang kosong dan upstream gagal. |
| M11 | Sebagian | Chat, streaming, riwayat, kontrol suara, status akses, BYOK dan isolasi lintas akun. Mikrofon serta audio native belum diuji. |
| A01 | Lulus lokal | Provisioning terkunci, dua upaya serentak, owner dilindungi dan akses langsung pengguna biasa mendapat 403. |
| A02 | Lulus lokal | Promosi, demosi, suspend, pemulihan, pencabutan sesi dan audit penolakan melalui API. |
| A03 | Sebagian | Rute, kredensial terenkripsi, penolakan konfigurasi, fallback, reservasi kuota dan settlement diuji lokal. Belum ada panggilan komersial. |
| A04 | Lulus lokal | Konflik alias, preview usang, merge, bookmark, pemetaan sumber, validasi URL dan satu pekerjaan bersama. |
| A05 | Lulus lokal | Status belum terkonfirmasi, antrean manual, heartbeat otomatis, lease, kegagalan dan tren antrean. |
| A06 | Lulus lokal | Owner dapat mematikan Lapse, panggilan berikutnya diblokir. Respons dan audit diperiksa untuk token serta identitas eksternal. |
| A07 | Lulus lokal | Usage dari ledger, pencarian audit, perubahan limit, policy registrasi dan pemeriksaan hak akses. |
| S01 | Lulus lokal | Timer NestJS sungguhan, jam Date dikontrol. Sebelum 07.13 kedua akun belum memiliki briefing hari itu. Jakarta dan New York masing-masing memperoleh satu baris saat waktunya, tanpa Run now. Belum ada bukti Cron hosted. |
| S02 | Lulus lokal | DST, lintas tengah malam, perubahan zona dan waktu, dua worker, recovery lease, retry dan pencegahan duplikasi notifikasi. |
| S03 | Sebagian | Push off tidak menghasilkan pengiriman. Briefing off menghentikan otomatisasi. Dialog penolakan OS dan tanda terima perangkat belum diuji. |
| V01 | Sebagian | Chromium dengan Expo Web 320, 390 dan 430 px di terang/gelap, pilihan System, teks diperbesar pada 430 px, serta Admin 1360 dan 375 px. Safe area, keyboard, pembaca layar dan gesture native masih perlu perangkat. |

### Cara mereproduksi dan membaca galeri

Gunakan Node 24, pnpm 11.25, Chromium dan database Compose `jarvis_dev` khusus di loopback. Kosongkan variabel koneksi hosted. Suite membuat dan membersihkan schema uji sendiri. Semua akun, domain artikel, hasil provider dan rekaman Lapse di galeri adalah fixture lokal. Layar dirender dari aplikasi yang dibangun, menggunakan API NestJS. HTML referensi tidak dijalankan sebagai aplikasi.

| Pemeriksaan | Hasil lokal |
|---|---|
| `pnpm lint` dan `git diff --check` | Lulus |
| `pnpm typecheck` | Lulus untuk API, Mobile dan Admin |
| `pnpm test` | 113 tes API dan 2 tes Mobile lulus, 0 gagal, 0 dilewati |
| `pnpm build:api` dan `pnpm build:admin` | Lulus |
| `expo export --platform all --max-workers 2` dari `apps/mobile` | Bundle Android, iOS dan Web berhasil. Belum menghasilkan APK atau IPA bertanda tangan |
| `pnpm test:interfaces` | Alur Chromium Mobile dan Admin lulus. Lihat galeri pendamping `jarvis-v2.html` |

Contoh perintah untuk verifikasi browser dengan port 3102, 8091 dan 8092 kosong, setelah menyiapkan DB lokal seperti [panduan Admin](ADMIN_CONSOLE.md).

```sh
pnpm build:api
JARVIS_ADMIN_API_ORIGIN=http://127.0.0.1:3102 pnpm build:admin
EXPO_PUBLIC_API_URL=http://127.0.0.1:3102 pnpm --filter @jarvis/mobile exec expo export --platform all --max-workers 2 --output-dir /tmp/jadm-v2-proof
CHROMIUM_PATH=/usr/bin/chromium JARVIS_TEST_WEB_DIST=/tmp/jadm-v2-proof JARVIS_UI_SCREENSHOTS=/tmp/v2-shots pnpm test:interfaces
pnpm build:admin
```

1. Suite mendaftarkan Mobile Editor dengan alamat acak `@example.test`. Pilih Student, cari CS, ganti ke Working professional dan cari soft eng. Tambahkan Photography untuk memengaruhi saran. Pilih satu chip, bolak-balik dua batch, cari AI dan tambahkan Japanese Architecture.
2. Nonaktifkan dan aktifkan kembali briefing, pilih 07.13 New York, lalu buka Radar. Di Explore ikuti Artificial Intelligence untuk memunculkan artikel uji yang tersimpan dan simpan bookmark. Gambar memperlihatkan keadaan kosong, persiapan, artikel siap dan Saved.
3. Suite memberi izin Lapse melalui API uji, meminta briefing dari UI dan memprosesnya melalui worker lokal. Tangkapan ini memperlihatkan hasil permintaan manual. Bukti eksekusi otomatis berasal dari tes timer terpisah di `admin.test.cjs`. Coba chat Lapse, buka Voice, ubah jadwal menjadi 08.45, muat ulang, lalu cek integrasi dan tema. Di layar 390 px, putuskan koneksi dan buka kembali Briefing untuk memeriksa artikel masih tampil tanpa data Lapse.
4. Admin memakai `owner@example.test` yang diprovisi lewat fungsi CLI yang sama. Ubah peran staff, simpan konfigurasi model uji, lihat preview merge, antrekan Run now, matikan lalu aktifkan Lapse dan ubah jam default. Sandi acak hanya hidup selama tes. Tidak ada akun uji permanen.

### Persiapan rilis dan rollback

1. Konfirmasi project dan backup yang sudah diuji pemulihannya. Untuk riwayat yang terakhir berakhir di `202612060012_cleanup_null_guard.cjs`, urutannya 13 personalization, 14 backgrounds, 15 management, 16 v2. Gunakan role `jarvis_migrator`, session pooler 5432 dan TLS terverifikasi. Jalankan `pnpm --filter @jarvis/api db:check`, `db:status`, `db:migrate`, lalu `db:status` pada target yang telah disetujui. Jangan buat ulang schema atau role yang ada. Terapkan kembali grant dan revoke lengkap pada [runbook produksi bagian 3](PRODUCTION_V1.md). Cek dengan `jarvis_api` di transaction pooler 6543, schema `jarvis`, tanpa hak DDL, ubah pemilik, edit audit atau tulis metadata Knex.
2. Simpan `JARVIS_DATABASE_URL` per role, `JARVIS_DATABASE_CA_BASE64` bila perlu, `JARVIS_JWT_SECRET`, `JARVIS_CREDENTIAL_KEY`, `JARVIS_WEB_ORIGINS` dan `JARVIS_CRON_SECRET` pada lingkungan yang tepat. Gunakan kunci independen. Bangun Admin dengan `JARVIS_ADMIN_API_ORIGIN` dan Mobile dengan `EXPO_PUBLIC_API_URL` sesuai HTTPS staging. Hanya origin yang boleh masuk bundle. Pastikan API mendukung setidaknya 30 detik per panggilan. Gunakan domain same-site dan refresh cookie aman. Detail provider dan variabel opsional ada di `.env.example` dan panduan produksi.
3. Jika owner belum ada, verifikasi UUID, email dan sandi akun aktif. Berikan hanya pada shell operator dengan koneksi migrasi sementara melalui `JARVIS_OWNER_ID`, `JARVIS_OWNER_EMAIL` dan `JARVIS_OWNER_PASSWORD`. Jalankan `pnpm --filter @jarvis/api owner:provision` satu kali. Hapus variabel sementara dan login ulang. Kelola peran berikutnya di Users. Jangan menyimpan sandi pada argumen CLI atau repository.
4. Aktifkan Cron, pg_net, Vault dan pgcrypto di staging. Simpan `jarvis_api_origin` dan `jarvis_cron_secret` di Vault, dengan secret yang sama dengan API. Setelah upgrade API terapkan `ops/supabase/cron.sql`. Periksa enam nama unik aktif di `cron.job`. Setiap menit SQL memeriksa kelayakan pekerjaan. Target discovery topik 120 menit dengan prioritas permintaan baru, polling artikel dan ranking 60 menit, briefing dan notifikasi 1 menit, pembersihan 1.440 menit. Frekuensi cek dan waktu diterimanya push dapat berbeda. Saat idle beberapa worker hanya menerima probe berkala. Tanpa Cron, konfigurasi produksi menonaktifkan timer proses dan antrean manual tidak dikonsumsi.
5. Untuk membuktikan pengiriman hosted, siapkan dua akun staging terisolasi, satu per zona. Atur waktu 07.13 sebelum jatuh tempo lokal, aktifkan briefing, matikan push dan hindari Run now maupun permintaan manual. Periksa `cron.job_run_details`, status HTTP 2xx di `net._http_response`, lalu cocokkan riwayat berikut di lingkungan terisolasi. Pastikan tepat satu hasil per akun dan tanggal, tidak muncul sebelum jatuh tempo, dan catat selisih aktual. Ganti jam sesudahnya untuk mengecek duplikasi. Ulangi dengan push di perangkat berizin. Jangan bagikan output sensitif.

```sql
select name, actor_id is null as automatic, started_at, finished_at, status
from jarvis.jarvis_job_runs
where name in ('proactive', 'notifications') and actor_id is null
order by started_at desc limit 30;

select timezone, local_date, content->>'scheduledTime' as scheduled,
       generated_at at time zone timezone as generated_local, status,
       count(*) over (partition by user_id, local_date) as daily_count
from jarvis.jarvis_briefings
where kind = 'daily' and timezone in ('Asia/Jakarta','America/New_York')
order by generated_at desc nulls last limit 20;
```

6. Jam yang hilang saat DST maju bergeser ke menit valid berikutnya. Jam berulang memakai kejadian pertama. Setelah outage, hanya hari lokal berjalan yang dikejar. Pekerjaan kedaluwarsa tidak membuat rangkaian briefing hari lalu. Satu catatan harian menjadi batas otomatis. Permintaan pertama lebih awal dapat mengisi catatan harian itu. Jeda, kuota, kapasitas batch, quiet hours dan provider dapat menunda hasil.
7. Untuk rollback hentikan enam jadwal bernama sesuai panduan produksi, tunggu lease selesai, matikan akses eksternal yang terdampak, kembalikan API dan klien yang kompatibel beserta skrip Cron versinya. Pertahankan schema dan riwayat Knex. Hindari rollback migrasi pada data aktif. Uji autentikasi, pembacaan artikel, hak akses, job dan jadwal sebelum mengaktifkan kembali.

### Yang belum terbukti di produksi

- Belum ada koneksi, migrasi, provisioning, deploy atau aktivasi Cron Supabase produksi. Periksa kapasitas, biaya invokasi, batas koneksi, grant aktual, latensi dan pengiriman di staging.
- Lapse hulu harus menyediakan kontrak terdelegasi. Biarkan `JARVIS_LAPSE_MODE=disabled` sampai uji issuer, akun, rotasi dan pencabutan lolos. Belum ada tautan item universal yang terverifikasi. Pengguna diarahkan membuka Lapse untuk mengubah data. Pencabutan jarak jauh bersifat best effort.
- Belum ada validasi dengan kredensial AI komersial, katalog berbayar, pencarian web atau RSS eksternal sungguhan. Tes katalog tidak membuktikan inferensi. Panggilan uji konfigurasi yang lambat dapat menunda perubahan admin lain selama transaksi berlangsung.
- Uji di Android dan iOS dengan build development bertanda tangan. Verifikasi penolakan dan pemberian izin mikrofon, interupsi audio, rekam, putar, keyboard, ukuran teks sistem, gesture refresh, redirect OAuth, push aktif/mati, token, receipt, deep link dan logout. Push memerlukan `JARVIS_PUSH_MODE`, `JARVIS_PUSH_KEY` dan bila relevan `JARVIS_EXPO_PUSH_ACCESS_TOKEN`.
- Retensi artikel awal tetap 7 hari dengan perlindungan referensi sesuai kebijakan lama. Pertimbangkan 30 hari setelah menilai ukuran DB dan biaya. Nilai awal lain tetap 10 rekomendasi, 5 permintaan AI per pengguna per hari, 30 topik dan 1 briefing otomatis per hari lokal.
