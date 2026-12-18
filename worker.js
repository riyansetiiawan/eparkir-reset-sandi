const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type"
};

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...CORS_HEADERS
    }
  });
}

function sanitizeKey(raw = "") {
  const cleaned = String(raw || "")
    .trim()
    .replace(/[.$#[\]/]/g, "_");
  return cleaned || "default";
}

function cleanText(raw) {
  return String(raw ?? "").trim();
}

function normalizeAlignment(raw, fallback = "LEFT") {
  const val = String(raw ?? "").trim().toUpperCase();
  if (val === "LEFT" || val === "CENTER" || val === "RIGHT") {
    return val;
  }
  return fallback;
}

function buildScopedPaymentKey(lokasiKey, userKey) {
  const cleanLokasi = sanitizeKey(lokasiKey || "default");
  const cleanUser = sanitizeKey(userKey || "");
  if (!cleanUser || cleanUser === "guest") {
    return cleanLokasi;
  }
  if (cleanLokasi.startsWith(`${cleanUser}_`)) {
    return cleanLokasi;
  }
  return sanitizeKey(`${cleanUser}_${cleanLokasi}`);
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    const path = url.pathname;

    try {
      if (request.method === "GET" && (path === "/" || path === "/health")) {
        const ping = await env.DB.prepare("SELECT 1 AS ok").first();
        return jsonResponse({ ok: true, service: "eparkir-db-api", db: ping?.ok === 1 });
      }

      // ================= KENDARAAN MASUK (D1) =================
      if (request.method === "GET" && path === "/entries/active") {
        const lokasiKey = sanitizeKey(url.searchParams.get("lokasi_key") || "default");
        const operatorUid = cleanText(url.searchParams.get("operator_uid") || url.searchParams.get("operatorUid") || "");
        const operatorEmail = cleanText(url.searchParams.get("operator_email") || url.searchParams.get("operatorEmail") || "").toLowerCase();
        const rawLimit = Number(url.searchParams.get("limit") || 100);
        const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(Math.trunc(rawLimit), 1), 300) : 100;

        let sql = `
          SELECT * FROM entry_transactions
          WHERE lokasi_key = ? AND UPPER(status) = 'MASUK'
        `;
        const binds = [lokasiKey];

        if (operatorUid) {
          sql += ` AND operator_uid = ?`;
          binds.push(operatorUid);
        } else if (operatorEmail) {
          sql += ` AND LOWER(TRIM(operator_email)) = ?`;
          binds.push(operatorEmail);
        }

        sql += ` ORDER BY waktu_masuk_millis DESC LIMIT ?`;
        binds.push(limit);

        const rows = await env.DB.prepare(sql).bind(...binds).all();

        return jsonResponse({
          ok: true,
          lokasi_key: lokasiKey,
          operator_uid: operatorUid || null,
          entries: rows?.results || []
        });
      }

      if (request.method === "GET" && path === "/entries/detail") {
        const id = cleanText(url.searchParams.get("id") || "");
        if (!id) {
          return jsonResponse({ ok: false, error: "id wajib diisi" }, 400);
        }

        const entry = await env.DB
          .prepare("SELECT * FROM entry_transactions WHERE id = ?")
          .bind(id)
          .first();

        return jsonResponse({
          ok: true,
          entry: entry || null
        });
      }

      // ================= TEMPLATE STRUK =================
      if (request.method === "GET" && path === "/templates") {
        const lokasiKey = sanitizeKey(url.searchParams.get("lokasi_key") || "default");

        const active = await env.DB
          .prepare("SELECT * FROM location_template_active WHERE lokasi_key = ?")
          .bind(lokasiKey)
          .first();

        const itemsResult = await env.DB
          .prepare("SELECT * FROM location_template_items WHERE lokasi_key = ? ORDER BY updated_at DESC")
          .bind(lokasiKey)
          .all();

        return jsonResponse({
          ok: true,
          lokasi_key: lokasiKey,
          active: active || null,
          items: itemsResult?.results || []
        });
      }

      // ================= TARIF PARKIR =================
      if (request.method === "GET" && path === "/tariffs") {
        const lokasiKey = sanitizeKey(url.searchParams.get("lokasi_key") || "default");

        let rule = await env.DB
          .prepare("SELECT * FROM tariff_rules WHERE lokasi_key = ?")
          .bind(lokasiKey)
          .first();

        if (!rule && lokasiKey !== "default") {
          rule = await env.DB
            .prepare("SELECT * FROM tariff_rules WHERE lokasi_key = 'default'")
            .first();
        }

        return jsonResponse({
          ok: true,
          lokasi_key: lokasiKey,
          rule: rule || null
        });
      }

      // ================= PEMBAYARAN & QRIS =================
      if (request.method === "GET" && path === "/payments") {
        const rawLokasi = url.searchParams.get("lokasi_key") || "default";
        const userKey = cleanText(url.searchParams.get("user_key") || url.searchParams.get("userKey") || "");
        const lokasiKey = buildScopedPaymentKey(rawLokasi, userKey);

        const paymentDefault = await env.DB
          .prepare("SELECT * FROM location_payment_default WHERE lokasi_key = ?")
          .bind(lokasiKey)
          .first();

        const itemsResult = await env.DB
          .prepare("SELECT * FROM location_payment_items WHERE lokasi_key = ? ORDER BY updated_at DESC")
          .bind(lokasiKey)
          .all();

        return jsonResponse({
          ok: true,
          lokasi_key: lokasiKey,
          user_key: userKey || null,
          default: paymentDefault || null,
          items: itemsResult?.results || []
        });
      }

      // ================= RIWAYAT TRANSAKSI KELUAR =================
      if (request.method === "GET" && path === "/payments/transactions") {
        const lokasiKey = sanitizeKey(url.searchParams.get("lokasi_key") || "default");
        const operatorUid = cleanText(url.searchParams.get("operator_uid") || url.searchParams.get("operatorUid") || "");
        const operatorEmail = cleanText(url.searchParams.get("operator_email") || url.searchParams.get("operatorEmail") || "").toLowerCase();
        const rawLimit = Number(url.searchParams.get("limit") || 50);
        const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(Math.trunc(rawLimit), 1), 200) : 50;

        let sql = `
          SELECT * FROM exit_payment_transactions
          WHERE lokasi_key = ?
        `;
        const binds = [lokasiKey];

        if (operatorUid) {
          sql += ` AND operator_uid = ?`;
          binds.push(operatorUid);
        } else if (operatorEmail) {
          sql += ` AND LOWER(TRIM(operator_email)) = ?`;
          binds.push(operatorEmail);
        }

        sql += ` ORDER BY created_at DESC LIMIT ?`;
        binds.push(limit);

        const txResult = await env.DB.prepare(sql).bind(...binds).all();

        return jsonResponse({
          ok: true,
          lokasi_key: lokasiKey,
          operator_uid: operatorUid || null,
          transactions: txResult?.results || []
        });
      }

      if (request.method === "POST") {
        const body = await request.json().catch(() => ({}));
        const userKey = cleanText(body.user_key ?? body.userKey ?? "");
        const lokasiKey = sanitizeKey(body.lokasi_key || body.lokasiKey || "default");
        const namaLokasi = String(body.nama_lokasi ?? body.namaLokasi ?? "");
        const operatorUid = cleanText(body.operator_uid ?? body.operatorUid ?? body.uid ?? "");
        const operatorEmail = cleanText(body.operator_email ?? body.operatorEmail ?? body.email ?? "");
        const updatedAt = Number(body.updated_at ?? body.updatedAt ?? body.diperbaruiPada ?? Date.now());

        // ================= POST KENDARAAN MASUK (D1) =================
        if (path === "/entries/upsert") {
          const id = cleanText(body.id || "");
          if (!id) {
            return jsonResponse({ ok: false, error: "id wajib diisi" }, 400);
          }

          const kodeGate = String(body.kode_gate ?? body.kodeGate ?? "");
          const alamatLokasi = String(body.alamat_lokasi ?? body.alamatLokasi ?? "");
          const platNomor = String(body.plat_nomor ?? body.platNomor ?? "").trim().toUpperCase();
          const jenisKendaraan = String(body.jenis_kendaraan ?? body.jenisKendaraan ?? "");
          const waktuMasuk = String(body.waktu_masuk ?? body.waktuMasuk ?? "");
          const waktuMasukMillis = Number(body.waktu_masuk_millis ?? body.waktuMasukMillis ?? updatedAt);
          const kodeBarcode = String(body.kode_barcode ?? body.kodeBarcode ?? "");
          const formatBarcode = String(body.format_barcode ?? body.formatBarcode ?? "");
          const fotoKendaraanUrl = String(
            body.foto_kendaraan_url ?? body.fotoKendaraanUrl ?? body.foto_url ?? body.fotoUrl ?? ""
          ).trim();
          const tarifAwal = Number(body.tarif_awal ?? body.tarifAwal ?? 0);
          const status = String(body.status ?? "MASUK");
          const tercetak = body.tercetak ? 1 : 0;

          await env.DB
            .prepare(`
              INSERT INTO entry_transactions (
                id, lokasi_key, nama_lokasi, operator_uid, operator_email,
                kode_gate, alamat_lokasi, plat_nomor, jenis_kendaraan,
                waktu_masuk, waktu_masuk_millis, kode_barcode, format_barcode,
                foto_kendaraan_url, tarif_awal, status, tercetak, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(id) DO UPDATE SET
                lokasi_key = excluded.lokasi_key,
                nama_lokasi = excluded.nama_lokasi,
                operator_uid = CASE
                  WHEN excluded.operator_uid != '' THEN excluded.operator_uid
                  ELSE entry_transactions.operator_uid
                END,
                operator_email = CASE
                  WHEN excluded.operator_email != '' THEN excluded.operator_email
                  ELSE entry_transactions.operator_email
                END,
                kode_gate = excluded.kode_gate,
                alamat_lokasi = excluded.alamat_lokasi,
                plat_nomor = excluded.plat_nomor,
                jenis_kendaraan = excluded.jenis_kendaraan,
                waktu_masuk = excluded.waktu_masuk,
                waktu_masuk_millis = excluded.waktu_masuk_millis,
                kode_barcode = excluded.kode_barcode,
                format_barcode = excluded.format_barcode,
                foto_kendaraan_url = CASE
                  WHEN excluded.foto_kendaraan_url != '' THEN excluded.foto_kendaraan_url
                  ELSE entry_transactions.foto_kendaraan_url
                END,
                tarif_awal = excluded.tarif_awal,
                status = excluded.status,
                tercetak = excluded.tercetak,
                updated_at = excluded.updated_at
            `)
            .bind(
              id,
              lokasiKey,
              namaLokasi,
              operatorUid,
              operatorEmail,
              kodeGate,
              alamatLokasi,
              platNomor,
              jenisKendaraan,
              waktuMasuk,
              waktuMasukMillis,
              kodeBarcode,
              formatBarcode,
              fotoKendaraanUrl,
              tarifAwal,
              status,
              tercetak,
              updatedAt
            )
            .run();

          return jsonResponse({
            ok: true,
            lokasi_key: lokasiKey,
            operator_uid: operatorUid,
            id,
            foto_kendaraan_url: fotoKendaraanUrl
          });
        }

        if (path === "/entries/printed") {
          const id = cleanText(body.id || "");
          if (!id) {
            return jsonResponse({ ok: false, error: "id wajib diisi" }, 400);
          }

          await env.DB
            .prepare(`
              UPDATE entry_transactions
              SET tercetak = 1, updated_at = ?
              WHERE id = ?
            `)
            .bind(updatedAt, id)
            .run();

          return jsonResponse({ ok: true, id, tercetak: true });
        }

        if (path === "/entries/delete") {
          const id = cleanText(body.id || "");
          if (!id) {
            return jsonResponse({ ok: false, error: "id wajib diisi" }, 400);
          }

          await env.DB
            .prepare("DELETE FROM entry_transactions WHERE id = ?")
            .bind(id)
            .run();

          return jsonResponse({ ok: true, id, deleted: true });
        }

        // ================= POST TEMPLATE STRUK =================
        if (path === "/templates/active/upsert") {
          const activeKode = String(
            body.active_template_kode ?? body.activeTemplateKode ?? body.template_kode ?? body.templateKode ?? "STANDAR_POS"
          );
          const templateKode = String(
            body.template_kode ?? body.templateKode ?? activeKode
          );
          const rataJudul = normalizeAlignment(body.rata_judul ?? body.rataJudul);
          const rataLabelLokasi = normalizeAlignment(body.rata_label_lokasi ?? body.rataLabelLokasi);
          const rataAlamat = normalizeAlignment(body.rata_alamat ?? body.rataAlamat);

          await env.DB
            .prepare(`
              INSERT INTO location_template_active (
                lokasi_key, nama_lokasi, active_template_kode, template_kode,
                judul, label_lokasi, alamat_gedung, catatan_tambahan,
                foto_gedung_base64, footer,
                rata_judul, rata_label_lokasi, rata_alamat, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(lokasi_key) DO UPDATE SET
                nama_lokasi = excluded.nama_lokasi,
                active_template_kode = excluded.active_template_kode,
                template_kode = excluded.template_kode,
                judul = excluded.judul,
                label_lokasi = excluded.label_lokasi,
                alamat_gedung = excluded.alamat_gedung,
                catatan_tambahan = excluded.catatan_tambahan,
                foto_gedung_base64 = excluded.foto_gedung_base64,
                footer = excluded.footer,
                rata_judul = excluded.rata_judul,
                rata_label_lokasi = excluded.rata_label_lokasi,
                rata_alamat = excluded.rata_alamat,
                updated_at = excluded.updated_at
            `)
            .bind(
              lokasiKey,
              namaLokasi,
              activeKode,
              templateKode,
              String(body.judul ?? ""),
              String(body.label_lokasi ?? body.labelLokasi ?? ""),
              String(body.alamat_gedung ?? body.alamatGedung ?? ""),
              String(body.catatan_tambahan ?? body.catatanTambahan ?? ""),
              String(body.foto_gedung_base64 ?? body.fotoGedungBase64 ?? ""),
              String(body.footer ?? ""),
              rataJudul,
              rataLabelLokasi,
              rataAlamat,
              updatedAt
            )
            .run();

          return jsonResponse({ ok: true, lokasi_key: lokasiKey, active_template_kode: activeKode });
        }

        if (path === "/templates/active/delete") {
          await env.DB
            .prepare("DELETE FROM location_template_active WHERE lokasi_key = ?")
            .bind(lokasiKey)
            .run();

          return jsonResponse({ ok: true, lokasi_key: lokasiKey, deleted: true });
        }

        if (path === "/templates/items/upsert") {
          const id = cleanText(body.id || "");
          if (!id) {
            return jsonResponse({ ok: false, error: "id wajib diisi" }, 400);
          }

          const jenisKode = String(body.jenis_kode ?? body.jenisKode ?? "STANDAR_POS");
          const namaTemplate = String(body.nama_template ?? body.namaTemplate ?? jenisKode);
          const isDefault = body.is_default_item ?? body.isDefaultItem ? 1 : 0;
          const rataJudul = normalizeAlignment(body.rata_judul ?? body.rataJudul);
          const rataLabelLokasi = normalizeAlignment(body.rata_label_lokasi ?? body.rataLabelLokasi);
          const rataAlamat = normalizeAlignment(body.rata_alamat ?? body.rataAlamat);

          await env.DB
            .prepare(`
              INSERT INTO location_template_items (
                id, lokasi_key, nama_lokasi, nama_template, jenis_kode,
                judul, label_lokasi, alamat_gedung, catatan_tambahan,
                foto_gedung_base64, footer,
                rata_judul, rata_label_lokasi, rata_alamat,
                is_default_item, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(lokasi_key, id) DO UPDATE SET
                nama_lokasi = excluded.nama_lokasi,
                nama_template = excluded.nama_template,
                jenis_kode = excluded.jenis_kode,
                judul = excluded.judul,
                label_lokasi = excluded.label_lokasi,
                alamat_gedung = excluded.alamat_gedung,
                catatan_tambahan = excluded.catatan_tambahan,
                foto_gedung_base64 = excluded.foto_gedung_base64,
                footer = excluded.footer,
                rata_judul = excluded.rata_judul,
                rata_label_lokasi = excluded.rata_label_lokasi,
                rata_alamat = excluded.rata_alamat,
                is_default_item = excluded.is_default_item,
                updated_at = excluded.updated_at
            `)
            .bind(
              id,
              lokasiKey,
              namaLokasi,
              namaTemplate,
              jenisKode,
              String(body.judul ?? ""),
              String(body.label_lokasi ?? body.labelLokasi ?? ""),
              String(body.alamat_gedung ?? body.alamatGedung ?? ""),
              String(body.catatan_tambahan ?? body.catatanTambahan ?? ""),
              String(body.foto_gedung_base64 ?? body.fotoGedungBase64 ?? ""),
              String(body.footer ?? ""),
              rataJudul,
              rataLabelLokasi,
              rataAlamat,
              isDefault,
              updatedAt
            )
            .run();

          return jsonResponse({ ok: true, lokasi_key: lokasiKey, id });
        }

        if (path === "/templates/items/delete") {
          const id = cleanText(body.id || "");
          if (!id) {
            return jsonResponse({ ok: false, error: "id wajib diisi" }, 400);
          }

          await env.DB
            .prepare("DELETE FROM location_template_items WHERE lokasi_key = ? AND id = ?")
            .bind(lokasiKey, id)
            .run();

          return jsonResponse({ ok: true, lokasi_key: lokasiKey, id, deleted: true });
        }

        // ================= POST TARIF PARKIR =================
        if (path === "/tariffs/upsert") {
          const kodeGate = String(body.kode_gate ?? body.kodeGate ?? "");
          const tarifPertamaMotor = Number(body.tarif_pertama_motor ?? body.tarifPertamaMotor ?? 0);
          const tarifBerikutnyaMotor = Number(body.tarif_berikutnya_motor ?? body.tarifBerikutnyaMotor ?? 0);
          const tarifPertamaMobil = Number(body.tarif_pertama_mobil ?? body.tarifPertamaMobil ?? 0);
          const tarifBerikutnyaMobil = Number(body.tarif_berikutnya_mobil ?? body.tarifBerikutnyaMobil ?? 0);
          const catatanTiketHilang = String(body.catatan_tiket_hilang ?? body.catatanTiketHilang ?? "");
          const dendaTiketHilang = Number(body.denda_tiket_hilang ?? body.dendaTiketHilang ?? 0);

          await env.DB
            .prepare(`
              INSERT INTO tariff_rules (
                lokasi_key, nama_lokasi, kode_gate,
                tarif_pertama_motor, tarif_berikutnya_motor,
                tarif_pertama_mobil, tarif_berikutnya_mobil,
                catatan_tiket_hilang, denda_tiket_hilang, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(lokasi_key) DO UPDATE SET
                nama_lokasi = excluded.nama_lokasi,
                kode_gate = excluded.kode_gate,
                tarif_pertama_motor = excluded.tarif_pertama_motor,
                tarif_berikutnya_motor = excluded.tarif_berikutnya_motor,
                tarif_pertama_mobil = excluded.tarif_pertama_mobil,
                tarif_berikutnya_mobil = excluded.tarif_berikutnya_mobil,
                catatan_tiket_hilang = excluded.catatan_tiket_hilang,
                denda_tiket_hilang = excluded.denda_tiket_hilang,
                updated_at = excluded.updated_at
            `)
            .bind(
              lokasiKey,
              namaLokasi,
              kodeGate,
              tarifPertamaMotor,
              tarifBerikutnyaMotor,
              tarifPertamaMobil,
              tarifBerikutnyaMobil,
              catatanTiketHilang,
              dendaTiketHilang,
              updatedAt
            )
            .run();

          return jsonResponse({ ok: true, lokasi_key: lokasiKey });
        }

        // ================= POST PEMBAYARAN & QRIS =================
        if (path === "/payments/default/upsert") {
          const paymentKey = buildScopedPaymentKey(lokasiKey, userKey);
          const namaLabel = String(body.nama_label ?? body.namaLabel ?? "");
          const metodeDefault = String(body.metode_default ?? body.metodeDefault ?? "TUNAI");
          const namaMerchantQris = String(body.nama_merchant_qris ?? body.namaMerchantQris ?? "");
          const qrisBase64 = String(body.qris_base64 ?? body.qrisBase64 ?? "");
          const qrisTersedia = body.qris_tersedia ?? body.qrisTersedia ?? qrisBase64.length > 0 ? 1 : 0;

          await env.DB
            .prepare(`
              INSERT INTO location_payment_default (
                lokasi_key, nama_lokasi, nama_label, metode_default,
                nama_merchant_qris, qris_base64, qris_tersedia, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(lokasi_key) DO UPDATE SET
                nama_lokasi = excluded.nama_lokasi,
                nama_label = excluded.nama_label,
                metode_default = excluded.metode_default,
                nama_merchant_qris = excluded.nama_merchant_qris,
                qris_base64 = excluded.qris_base64,
                qris_tersedia = excluded.qris_tersedia,
                updated_at = excluded.updated_at
            `)
            .bind(
              paymentKey,
              namaLokasi,
              namaLabel,
              metodeDefault,
              namaMerchantQris,
              qrisBase64,
              qrisTersedia,
              updatedAt
            )
            .run();

          return jsonResponse({ ok: true, lokasi_key: paymentKey, user_key: userKey || null });
        }

        if (path === "/payments/default/delete") {
          const paymentKey = buildScopedPaymentKey(lokasiKey, userKey);
          await env.DB
            .prepare("DELETE FROM location_payment_default WHERE lokasi_key = ?")
            .bind(paymentKey)
            .run();

          return jsonResponse({ ok: true, lokasi_key: paymentKey, deleted: true });
        }

        if (path === "/payments/items/upsert") {
          const id = cleanText(body.id || "");
          if (!id) {
            return jsonResponse({ ok: false, error: "id wajib diisi" }, 400);
          }

          const paymentKey = buildScopedPaymentKey(lokasiKey, userKey);
          const namaLabel = String(body.nama_label ?? body.namaLabel ?? "");
          const metodeKode = String(body.metode_kode ?? body.metodeKode ?? "TUNAI");
          const namaMerchantQris = String(body.nama_merchant_qris ?? body.namaMerchantQris ?? "");
          const qrisBase64 = String(body.qris_base64 ?? body.qrisBase64 ?? "");
          const isDefault = body.is_default ?? body.isDefault ? 1 : 0;

          await env.DB
            .prepare(`
              INSERT INTO location_payment_items (
                id, lokasi_key, nama_lokasi, nama_label, metode_kode,
                nama_merchant_qris, qris_base64, is_default, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(lokasi_key, id) DO UPDATE SET
                nama_lokasi = excluded.nama_lokasi,
                nama_label = excluded.nama_label,
                metode_kode = excluded.metode_kode,
                nama_merchant_qris = excluded.nama_merchant_qris,
                qris_base64 = excluded.qris_base64,
                is_default = excluded.is_default,
                updated_at = excluded.updated_at
            `)
            .bind(
              id,
              paymentKey,
              namaLokasi,
              namaLabel,
              metodeKode,
              namaMerchantQris,
              qrisBase64,
              isDefault,
              updatedAt
            )
            .run();

          return jsonResponse({ ok: true, lokasi_key: paymentKey, user_key: userKey || null, id });
        }

        if (path === "/payments/items/delete") {
          const id = cleanText(body.id || "");
          if (!id) {
            return jsonResponse({ ok: false, error: "id wajib diisi" }, 400);
          }

          const paymentKey = buildScopedPaymentKey(lokasiKey, userKey);
          await env.DB
            .prepare("DELETE FROM location_payment_items WHERE lokasi_key = ? AND id = ?")
            .bind(paymentKey, id)
            .run();

          return jsonResponse({ ok: true, lokasi_key: paymentKey, id, deleted: true });
        }

        if (path === "/payments/transactions/upsert") {
          const id = cleanText(body.id || "") || `tx_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
          const kodeGate = String(body.kode_gate ?? body.kodeGate ?? "");
          const gateKeluar = String(body.gate_keluar ?? body.gateKeluar ?? kodeGate);
          const namaOperator = String(body.nama_operator ?? body.namaOperator ?? "");
          const kodeTiket = String(body.kode_tiket ?? body.kodeTiket ?? "");
          const platNomor = String(body.plat_nomor ?? body.platNomor ?? "");
          const jenisKendaraan = String(body.jenis_kendaraan ?? body.jenisKendaraan ?? "");
          const waktuMasuk = String(body.waktu_masuk ?? body.waktuMasuk ?? "");
          const waktuKeluar = String(body.waktu_keluar ?? body.waktuKeluar ?? "");
          const durasiTeks = String(body.durasi_teks ?? body.durasiTeks ?? "");
          const biayaParkir = Number(body.biaya_parkir ?? body.biayaParkir ?? 0);
          const biayaDenda = Number(body.biaya_denda ?? body.biayaDenda ?? 0);
          const totalTagihan = Number(body.total_tagihan ?? body.totalTagihan ?? biayaParkir + biayaDenda);
          const metodePembayaran = String(body.metode_pembayaran ?? body.metodePembayaran ?? "TUNAI");
          const rawUangDiterima = body.uang_diterima ?? body.uangDiterima;
          const uangDiterima = rawUangDiterima === null || rawUangDiterima === undefined || rawUangDiterima === ""
            ? null
            : Number(rawUangDiterima);
          const kembalian = Number(body.kembalian ?? 0);
          const nomorReferensiQris = String(body.nomor_referensi_qris ?? body.nomorReferensiQris ?? "");
          const namaMerchantQris = String(body.nama_merchant_qris ?? body.namaMerchantQris ?? "");
          const nomorKartu = String(body.nomor_kartu ?? body.nomorKartu ?? "");
          const saldoAwal = Number(body.saldo_awal ?? body.saldoAwal ?? 0);
          const pembayaranParkirKartu = Number(body.pembayaran_parkir_kartu ?? body.pembayaranParkirKartu ?? 0);
          const saldoTersisa = Number(body.saldo_tersisa ?? body.saldoTersisa ?? 0);
          const createdAt = Number(body.created_at ?? body.createdAt ?? updatedAt);

          await env.DB
            .prepare(`
              INSERT INTO exit_payment_transactions (
                id, lokasi_key, nama_lokasi, operator_uid, operator_email,
                kode_gate, gate_keluar, nama_operator, kode_tiket,
                plat_nomor, jenis_kendaraan, waktu_masuk, waktu_keluar, durasi_teks,
                biaya_parkir, biaya_denda, total_tagihan,
                metode_pembayaran, uang_diterima, kembalian,
                nomor_referensi_qris, nama_merchant_qris,
                nomor_kartu, saldo_awal, pembayaran_parkir_kartu, saldo_tersisa,
                created_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(id) DO UPDATE SET
                lokasi_key = excluded.lokasi_key,
                nama_lokasi = excluded.nama_lokasi,
                operator_uid = CASE
                  WHEN excluded.operator_uid != '' THEN excluded.operator_uid
                  ELSE exit_payment_transactions.operator_uid
                END,
                operator_email = CASE
                  WHEN excluded.operator_email != '' THEN excluded.operator_email
                  ELSE exit_payment_transactions.operator_email
                END,
                kode_gate = excluded.kode_gate,
                gate_keluar = excluded.gate_keluar,
                nama_operator = excluded.nama_operator,
                kode_tiket = excluded.kode_tiket,
                plat_nomor = excluded.plat_nomor,
                jenis_kendaraan = excluded.jenis_kendaraan,
                waktu_masuk = excluded.waktu_masuk,
                waktu_keluar = excluded.waktu_keluar,
                durasi_teks = excluded.durasi_teks,
                biaya_parkir = excluded.biaya_parkir,
                biaya_denda = excluded.biaya_denda,
                total_tagihan = excluded.total_tagihan,
                metode_pembayaran = excluded.metode_pembayaran,
                uang_diterima = excluded.uang_diterima,
                kembalian = excluded.kembalian,
                nomor_referensi_qris = excluded.nomor_referensi_qris,
                nama_merchant_qris = excluded.nama_merchant_qris,
                nomor_kartu = excluded.nomor_kartu,
                saldo_awal = excluded.saldo_awal,
                pembayaran_parkir_kartu = excluded.pembayaran_parkir_kartu,
                saldo_tersisa = excluded.saldo_tersisa,
                created_at = excluded.created_at
            `)
            .bind(
              id,
              lokasiKey,
              namaLokasi,
              operatorUid,
              operatorEmail,
              kodeGate,
              gateKeluar,
              namaOperator,
              kodeTiket,
              platNomor,
              jenisKendaraan,
              waktuMasuk,
              waktuKeluar,
              durasiTeks,
              biayaParkir,
              biayaDenda,
              totalTagihan,
              metodePembayaran,
              uangDiterima,
              kembalian,
              nomorReferensiQris,
              namaMerchantQris,
              nomorKartu,
              saldoAwal,
              pembayaranParkirKartu,
              saldoTersisa,
              createdAt
            )
            .run();

          return jsonResponse({ ok: true, lokasi_key: lokasiKey, operator_uid: operatorUid, id });
        }

        if (path === "/payments/transactions/delete") {
          const id = cleanText(body.id || "");
          const kodeTiket = cleanText(body.kode_tiket ?? body.kodeTiket ?? "");
          if (!id && !kodeTiket) {
            return jsonResponse({ ok: false, error: "id atau kode_tiket wajib diisi" }, 400);
          }

          if (id) {
            await env.DB
              .prepare("DELETE FROM exit_payment_transactions WHERE id = ?")
              .bind(id)
              .run();
          }
          if (kodeTiket) {
            await env.DB
              .prepare("DELETE FROM exit_payment_transactions WHERE kode_tiket = ?")
              .bind(kodeTiket)
              .run();
          }

          return jsonResponse({
            ok: true,
            id: id || null,
            kode_tiket: kodeTiket || null,
            deleted: true
          });
        }
      }

      return jsonResponse({ ok: false, error: "Endpoint tidak ditemukan" }, 404);
    } catch (err) {
      return jsonResponse({ ok: false, error: String(err?.message || err) }, 500);
    }
  }
};
