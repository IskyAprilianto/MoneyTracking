# Ruang Finansial

Aplikasi pengelola keuangan pribadi berbahasa Indonesia. Server hanya menerima koneksi dari komputer ini, tidak membutuhkan layanan cloud, paket npm, atau akses internet saat digunakan.

## Menjalankan

Persyaratan: Node.js 22.13 atau lebih baru (SQLite menggunakan modul bawaan `node:sqlite`).

```powershell
npm start
```

Buka http://127.0.0.1:4317. Hentikan server dengan `Ctrl+C`. Jika port 4317 sudah dipakai, jalankan `$env:PORT=4318; npm start`, lalu buka port tersebut.

## Penyimpanan dan backup

Database utama berada di `data/ruang-finansial.sqlite`. Database tidak dihapus saat aplikasi atau kode diperbarui. Backup terverifikasi berada di `data/backups/`; aplikasi membuat backup harian saat dibuka dan ketika tetap berjalan, serta menyediakan backup manual, unduh, dan pemulihan dari file SQLite. Sebelum pemulihan, file diperiksa integritas dan skemanya, lalu database aktif dicadangkan.

Jangan menghapus atau memindahkan folder `data` jika ingin mempertahankan riwayat. Salin backup ke media penyimpanan lain untuk perlindungan terhadap kerusakan perangkat.

## Fitur pada rilis awal

- Dashboard dengan filter periode, ringkasan rekening, arus kas, komposisi pengeluaran, transaksi terbesar, dan peringatan anggaran.
- Pencatatan, edit, hapus dengan konfirmasi, pencarian, filter, serta urut transaksi. Kategori dapat diketik sendiri.
- Beberapa rekening, saldo awal, dan transfer tanpa menghitung transfer sebagai pemasukan/pengeluaran.
- CRUD rekening: tambah, edit nama/jenis/saldo awal, dan hapus rekening yang belum memiliki riwayat finansial.
- Anggaran bulanan per kategori, tujuan tabungan, serta halaman Tabungan khusus yang merangkum saldo rekening bertipe Tabungan dan riwayat mutasinya.
- Tema gelap, terang, atau mengikuti pengaturan sistem.
- Ekspor transaksi CSV, backup SQLite, dan pemulihan backup yang diverifikasi.
- Data finansial tidak diisi dengan transaksi contoh.

## Pengembangan dan pengujian

```powershell
npm run check
npm test
```

Pengujian integrasi memakai direktori database sementara dan menghapusnya setelah selesai.

## Deploy ke Cloudflare Workers + D1

Proyek menyediakan backend Worker di `worker.js`, frontend statis di `public/`, dan migrasi D1 di `migrations/`. Setiap akun memiliki data yang dipisahkan berdasarkan `user_id`. Database Cloudflare adalah database baru dan **tidak otomatis berisi data dari `data/ruang-finansial.sqlite`**. Deploy cloud juga tidak menyediakan backup/pemulihan SQLite; gunakan ekspor CSV dan siapkan strategi backup D1 terpisah.

1. Buat akun Cloudflare dan aktifkan Workers. Superadmin dibuat otomatis dari Worker Secrets saat login pertama; setelah itu hanya superadmin yang dapat membuat akun pengguna dari aplikasi. Setiap data akun dipisahkan berdasarkan `user_id` di D1; sesi bertanda tangan berlaku 8 jam.
2. Jalankan `npm install`.
3. Buat database: `npm run cf:d1:create`. Salin `database_id` dari output ke `wrangler.jsonc`, menggantikan `REPLACE_WITH_D1_DATABASE_ID`.
4. Untuk pengujian lokal, salin `.dev.vars.example` menjadi `.dev.vars` dan ganti nilainya, lalu jalankan `npm run cf:dev`. Perintah `npm run cf:deploy` otomatis menerapkan migrasi tabel ke D1 remote sebelum deploy Worker.

Sebelum deploy, simpan Worker Secrets (jangan menaruh nilainya di file proyek):

```powershell
npx wrangler secret put SUPERADMIN_USERNAME
npx wrangler secret put SUPERADMIN_PASSWORD
npx wrangler secret put SESSION_SECRET
```

Atur username superadmin (3–32 karakter) dan password kuat (minimal 12 karakter). Login pertama membuat akun superadmin di D1. Dari tombol **Akun**, superadmin dapat membuat, mengubah username/password, dan menghapus akun pengguna. Penghapusan bersifat permanen serta menghapus seluruh data keuangan milik pengguna tersebut. Password disimpan sebagai hash. Setiap pengguna hanya dapat melihat dan mengubah data keuangannya sendiri. Belum tersedia verifikasi email atau pemulihan password. Buat nilai acak minimal 32 karakter untuk `SESSION_SECRET`, misalnya dengan `node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"`.

Jika deploy melalui Cloudflare Workers Builds, atur deploy command menjadi `npm run cf:deploy` agar migrasi berjalan otomatis. Pastikan ketiga secrets sudah disetel untuk Worker `moneytracking` dan Build memiliki izin untuk menerapkan migrasi D1.

Untuk memakai akun Cloudflare yang sama pada konfigurasi Workers, login terlebih dahulu melalui `npx wrangler login`. Data lokal yang sudah ada tetap tersimpan di SQLite lokal dan perlu dimigrasikan secara terpisah jika ingin tersedia di D1. Backup SQLite lokal tidak dapat dipulihkan langsung ke D1.

## Catatan dependensi offline

Frontend menggunakan JavaScript browser dan canvas lokal untuk grafik, SVG inline untuk ikon, serta font sistem dengan Inter sebagai pilihan bila tersedia di komputer. Tidak ada aset CDN atau paket runtime eksternal, sehingga instalasi dan penggunaan aplikasi tidak memerlukan internet.

Otomatisasi pemasukan berulang, kalender finansial, profil/PIN, pengingat, serta ekspor Excel/PDF belum termasuk rilis awal dan dapat ditambahkan bertahap tanpa mengubah penyimpanan ledger SQLite.
