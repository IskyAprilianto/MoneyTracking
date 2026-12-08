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
- Anggaran bulanan per kategori dan tujuan tabungan dengan riwayat setor/tarik. Mutasi tabungan dicatat sebagai transfer rekening.
- Ekspor transaksi CSV, backup SQLite, dan pemulihan backup yang diverifikasi.
- Data finansial tidak diisi dengan transaksi contoh.

## Pengembangan dan pengujian

```powershell
npm run check
npm test
```

Pengujian integrasi memakai direktori database sementara dan menghapusnya setelah selesai.

## Deploy ke Cloudflare Workers + D1

Proyek menyediakan backend Worker di `worker.js`, frontend statis di `public/`, dan skema awal D1 di `migrations/0001_initial.sql`. Database Cloudflare adalah database baru dan **tidak otomatis berisi data dari `data/ruang-finansial.sqlite`**. Deploy cloud juga tidak menyediakan backup/pemulihan SQLite; gunakan ekspor CSV dan siapkan strategi backup D1 terpisah.

1. Buat akun Cloudflare dan aktifkan Workers. **Jangan publikasikan URL Worker sebelum akses dilindungi.** Worker ini belum memiliki login sendiri. Gunakan domain yang dikelola Cloudflare, lindungi hostname dengan aplikasi Cloudflare Access (Zero Trust → Access → Applications → Self-hosted), dan buat policy yang hanya mengizinkan email Anda. Tes lewat jendela privat: aplikasi harus meminta login sebelum halaman maupun API dapat diakses.
2. Jalankan `npm install`.
3. Buat database: `npm run cf:d1:create`. Salin `database_id` dari output ke `wrangler.jsonc`, menggantikan `REPLACE_WITH_D1_DATABASE_ID`.
4. Terapkan skema ke D1: `npm run cf:d1:migrate:remote`.
5. Jalankan lokal dengan D1 lokal: `npm run cf:dev`. Deploy dengan `npm run cf:deploy`.

Untuk memakai akun Cloudflare yang sama pada konfigurasi Workers, login terlebih dahulu melalui `npx wrangler login`. Data lokal yang sudah ada tetap tersimpan di SQLite lokal dan perlu dimigrasikan secara terpisah jika ingin tersedia di D1. Backup SQLite lokal tidak dapat dipulihkan langsung ke D1.

## Catatan dependensi offline

Frontend menggunakan JavaScript browser dan canvas lokal untuk grafik, SVG inline untuk ikon, serta font sistem dengan Inter sebagai pilihan bila tersedia di komputer. Tidak ada aset CDN atau paket runtime eksternal, sehingga instalasi dan penggunaan aplikasi tidak memerlukan internet.

Otomatisasi pemasukan berulang, kalender finansial, profil/PIN, pengingat, serta ekspor Excel/PDF belum termasuk rilis awal dan dapat ditambahkan bertahap tanpa mengubah penyimpanan ledger SQLite.
