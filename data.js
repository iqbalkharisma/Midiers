/* =========================================================
   IT Support Midi — Default Playbook Data
   ========================================================= */

const DEFAULT_PLAYBOOK_ITEMS = [
  {
    id: 'sql-1',
    type: 'sql',
    category: 'Penjualan',
    title: 'Hapus Double Struk Penjualan',
    desc: 'Gunakan saat kasir tidak sengaja memproses transaksi yang sama dua kali.',
    risk: 'danger',
    pinned: true,
    tags: ['#penjualan', '#struk', '#urgent'],
    content: "DELETE FROM tb_penjualan\nWHERE no_struk = '{{no_struk}}'\n  AND tanggal = '{{tanggal}}';",
    updatedAt: '2026-12-23'
  },
  {
    id: 'sql-2',
    type: 'sql',
    category: 'Penjualan',
    title: 'Cek Detail Transaksi Struk (Pre-Check)',
    desc: 'Selalu jalankan query SELECT ini sebelum melakukan UPDATE atau DELETE.',
    risk: 'safe',
    pinned: true,
    tags: ['#penjualan', '#cek-data'],
    content: "SELECT no_struk, tanggal, total_bayar, metode_bayar, kasir_id\nFROM tb_penjualan\nWHERE no_struk = '{{no_struk}}';",
    updatedAt: '2026-12-23'
  },
  {
    id: 'sql-3',
    type: 'sql',
    category: 'Kasir/Shift',
    title: 'Update Metode Pembayaran (Cash -> QRIS)',
    desc: 'Perbaiki salah pilih metode bayar oleh kasir sebelum tutup shift.',
    risk: 'danger',
    pinned: false,
    tags: ['#kasir', '#qris', '#shift'],
    content: "UPDATE tb_penjualan\nSET metode_bayar = '{{metode_baru}}'\nWHERE no_struk = '{{no_struk}}'\n  AND kode_toko = '{{kode_toko}}';",
    updatedAt: '2026-12-23'
  },
  {
    id: 'hw-1',
    type: 'hardware',
    category: 'Printer',
    title: 'Printer Kasir Epson TM-T82 Tidak Cetak / Lampu Error Merah',
    desc: 'Penanganan cepat saat printer thermal kasir macet atau tidak merespons.',
    risk: 'safe',
    pinned: true,
    tags: ['#epson-t82', '#printer', '#kasir'],
    content: "Cek apakah kertas thermal habis atau terpasang terbalik (sisi mengkilap di bawah)\nBuka cover, pastikan tidak ada potongan kertas tersangkut di cutter\nMatikan printer 10 detik, tekan tombol FEED sambil nyalakan untuk Self-Test\nCek kabel USB / LAN di belakang CPU kasir, pastikan terpasang kencang\nBuka Control Panel > Devices and Printers, pastikan status 'Ready' (tidak Offline)",
    updatedAt: '2026-12-23'
  },
  {
    id: 'hw-2',
    type: 'hardware',
    category: 'Timbangan',
    title: 'Timbangan Digital Tidak Muncul Berat / Koneksi Putus',
    desc: 'Troubleshooting timbangan area fresh yang gagal kirim data ke POS.',
    risk: 'safe',
    pinned: false,
    tags: ['#timbangan', '#fresh', '#serial-port'],
    content: "Pastikan timbangan berada di permukaan datar dan tidak ada barang menempel\nTekan tombol ZERO / TARE untuk kalibrasi nol\nCek kabel RS232 / USB-to-Serial yang terhubung ke PC kasir\nCek Device Manager > Ports (COM & LPT), pastikan nomor COM sesuai settingan POS\nRestart aplikasi POS jika port baru dicolok ulang",
    updatedAt: '2026-12-23'
  },
  {
    id: 'hw-3',
    type: 'hardware',
    category: 'CCTV',
    title: 'CCTV Toko Blank / No Signal di Monitor',
    desc: 'Langkah pengecekan kamera CCTV yang tiba-tiba mati atau buram.',
    risk: 'safe',
    pinned: false,
    tags: ['#cctv', '#dvr', '#nvr'],
    content: "Cek adaptor power supply 12V di area plafon/rak server (lampu indikator menyala?)\nPeriksa konektor BNC / RJ45 di belakang DVR/NVR, coba tukar ke port yang sehat\nCek apakah kabel LAN/Coaxial ada yang tertekuk atau digigit tikus\nRestart DVR/NVR jika semua channel ikut freeze",
    updatedAt: '2026-12-23'
  },
  {
    id: 'sop-1',
    type: 'sop',
    category: 'POS/CPU',
    title: 'Checklist Sebelum Ganti CPU Kasir Baru',
    desc: 'Pastikan semua data dan settingan toko aman sebelum tukar unit CPU.',
    risk: 'safe',
    pinned: false,
    tags: ['#sop', '#cpu', '#kasir'],
    content: "Backup folder database lokal / transaksi harian yang belum terkirim ke HO\nCatat IP Address static PC kasir, Gateway, dan DNS\nCatat nama Printer & Port COM Timbangan yang aktif\nPastikan aplikasi POS sudah tutup shift (EOD) sebelum cabut unit lama",
    updatedAt: '2026-12-23'
  }
];
