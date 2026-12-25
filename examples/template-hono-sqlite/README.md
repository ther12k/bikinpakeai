# Template Hono + Bun + SQLite

Template fullstack kecil yang bisa disalin: Hono, Bun, `bun:sqlite`, halaman
catatan sederhana, dan CRUD JSON nyata. Tujuannya membuktikan pola persistence
lokal yang benar—bukan mengklaim semua host gratis menyimpan file selamanya.

## Yang terbukti di repo ini

Test lokal membuktikan:

- CRUD `GET/POST/PATCH/DELETE /api/notes` + validasi dan 404.
- Migrasi bernomor idempoten dalam transaksi `IMMEDIATE`.
- `journal_mode=WAL`, `synchronous=FULL`, `foreign_keys=ON`,
  `busy_timeout=5000` pada setiap koneksi.
- Data tetap ada setelah **proses server benar-benar direstart** dengan
  `APP_DATA_DIR` yang sama.
- Backup konsisten dengan `VACUUM INTO`, lalu snapshot dibuka sebagai database
  terpisah dan isinya cocok (backup-restore roundtrip).

## Yang belum terbukti

- **Persistence Hostinger Free lintas redeploy belum terbukti.** Jangan simpan
  data penting hanya karena aplikasi berhasil start/deploy. Uji direktori data
  dengan data disposable: tulis baris unik → redeploy → restart → sleep/wake →
  baca baris yang sama. Bila hilang, pakai database eksternal/VPS.
- Template belum punya login/admin installer. CRUD terbuka untuk siapa pun yang
  bisa mengakses server. Tambahkan autentikasi, otorisasi, rate limit, dan
  HTTPS sebelum data pribadi atau produksi.
- Cloudflare D1 dan Turso bukan pengganti drop-in untuk `bun:sqlite`: keduanya
  butuh adapter/client dan perubahan deployment. Lihat alternatif di bawah.

## Jalankan lokal

Butuh Bun 1.5.0 (versi yang dipin template).

```sh
cd examples/template-hono-sqlite
bun install --frozen-lockfile
bun run dev
```

Buka <http://localhost:3000>. Secara lokal database dibuat di
`./data/app.sqlite` (diabaikan Git). Direktori data terpisah dari output build;
template ini tidak punya langkah build.

Konfigurasi:

| Env | Arti |
| --- | --- |
| `PORT` | Port HTTP, default `3000`. |
| `HOST` | Bind host, default `127.0.0.1` (loopback saja karena belum ada login). Set eksplisit, mis. `0.0.0.0`, hanya bila host/platform memang memerlukannya dan akses sudah dibatasi/diautentikasi. |
| `APP_DATA_DIR` | Direktori data; file menjadi `$APP_DATA_DIR/app.sqlite`. |
| `DATABASE_PATH` | Override path file database; menang atas `APP_DATA_DIR`. |
| `NODE_ENV=production` | Mewajibkan `DATABASE_PATH` atau `APP_DATA_DIR` absolut. |

Contoh produksi generik:

```sh
NODE_ENV=production APP_DATA_DIR=/private/app-data PORT=3000 bun run start
```

Path produksi harus privat, bisa ditulis proses aplikasi, berada di luar folder
yang diganti saat redeploy, dan sudah diverifikasi bertahan pada host tujuan.

## Test

```sh
bun run check
bun test tests/
```

Test restart memakai direktori sementara dan dua proses server berurutan.
Test backup membuat snapshot `VACUUM INTO` dan membukanya kembali.

## Backup dan restore

Buat snapshot baru (tidak menimpa file lama):

```sh
APP_DATA_DIR=/private/app-data bun run backup -- /private/backups/app-2026-12-25.sqlite
```

Tanpa argumen, backup ditulis ke `./backups/app-<timestamp>.sqlite`.
**Ekspor salinan keluar host.** Backup di host yang sama tidak melindungi dari
kehilangan akun/host/direktori.

Restore manual yang aman:

1. Hentikan aplikasi.
2. Simpan database lama sebagai salinan terpisah.
3. Salin snapshot terverifikasi ke `DATABASE_PATH`/`$APP_DATA_DIR/app.sqlite`.
4. Hapus file `-wal`/`-shm` lama yang berpasangan dengan database lama bila ada;
   jangan mencampur WAL lama dengan snapshot.
5. Start aplikasi, cek `/health`, lalu baca data contoh yang dikenal.

Jangan menyalin file database utama yang sedang hidup di mode WAL sebagai
backup; gunakan `VACUUM INTO` di atas.

## Hostinger Free (belum terbukti persistence-nya)

Katalog bikinpakeai mencatat preset Hono/Bun dan batas Free yang diverifikasi
2026-12-24; syarat vendor bisa berubah dan hanya sebagian akun memenuhi
syarat. Bila mencoba:

1. Deploy salinan template ini dari GitHub dengan runtime Bun dan entry
   `src/server.ts` (sesuaikan bila panel meminta entry lain; jangan diam-diam
   mengubah lokasi data).
2. Set `NODE_ENV=production` dan `APP_DATA_DIR` ke direktori privat absolut
   yang menurut host berada di luar output/checkout yang diganti redeploy.
3. Batasi akses publik sampai autentikasi ditambahkan. Bila nanti ada installer
   admin, kunci setup hanya untuk operator lewat HTTPS sebelum dibuka publik;
   pengunjung pertama tidak boleh bisa mengklaim admin.
4. Lakukan uji disposable lintas redeploy/restart/sleep-wake di atas dan ekspor
   backup keluar host sebelum data nyata.

Deploy/runtime PerpusKu pernah terbukti pada 2026-12-23, tetapi itu **bukan**
bukti file SQLite template ini bertahan lintas redeploy di Hostinger Free.

## Alternatif Cloudflare D1 / Turso

- **Cloudflare Workers + D1:** cocok bila ingin SQLite terkelola di edge.
  Pindahkan route Hono ke Workers, ganti `bun:sqlite` dengan binding D1,
  jalankan migrasi lewat tooling D1, dan uji batas CPU/request/row Free.
  File lokal dan `VACUUM INTO` tidak berlaku sama.
- **Turso:** cocok bila aplikasi tetap di host Bun/container tetapi database
  ingin eksternal. Ganti layer `src/db.ts` dengan client libSQL/Turso,
  simpan kredensial di secret host (bukan repo), dan uji backup/export serta
  latensi. Jangan mengklaim kompatibel sebelum adapter dan test-nya ada.

Pilihan stack dan batas gratis yang lebih lengkap ada di
[`docs/STACK-DEPLOY-OFFERS.md`](../../docs/STACK-DEPLOY-OFFERS.md).
