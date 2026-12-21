// mux.js'in her çıktısından yalnızca küçük moof başlıklarını JS belleğinde
// tutuyoruz. Büyük mdat içeriği Blob deposuna geçince giriş dizisi bırakılır.
function mp4Boxes(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const boxes = [];
  for (let at = 0; at < bytes.length;) {
    const size = view.getUint32(at);
    if (size < 8 || at + size > bytes.length) throw Error("Geçersiz MP4 kutusu.");
    const name = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    boxes.push({ name, at, bytes: bytes.subarray(at, at + size) });
    at += size;
  }
  return boxes;
}

function compactFragment(bytes) {
  return mp4Boxes(bytes).map(({ name, at, bytes }) => {
    if (name === "mdat") return { name, at: at + 8, blob: new Blob([bytes.subarray(8)]) };
    // subarray tek başına bütün fragmanın tamponunu canlı tutardı.
    return { name, at, bytes: new Uint8Array(bytes) };
  });
}

// Girdi, mux.js 6.3'ün init segmenti ve yukarıdaki fragman dizileridir.
// Harici dosya veya saat kullanılmaz. Tek mdat içindeki her trun bir chunk olur.
function defragMp4(init, fragments, additional = []) {
  const view = a => new DataView(a.buffer, a.byteOffset, a.byteLength);
  const children = a => mp4Boxes(a.subarray(8));
  const get = (boxes, name) => boxes.find(b => b.name === name)?.bytes;
  function words(values) {
    const a = new Uint8Array(4 * values.length);
    const v = view(a);
    values.forEach((n, i) => v.setUint32(i * 4, n));
    return a;
  }
  function box(name, ...parts) {
    const a = new Uint8Array(8 + parts.reduce((n, p) => n + p.length, 0));
    view(a).setUint32(0, a.length);
    a.set(Array.from(name, c => c.charCodeAt(0)), 4);
    let at = 8;
    for (const p of parts) {
      a.set(p, at);
      at += p.length;
    }
    return a;
  }
  // mux.js init içinde mvhd, tkhd ve mdhd sürüm 0'dır. Süre 32 bite
  // sığmıyorsa zaman alanlarını sürüm 1'e genişlet, diğer alanları koru.
  function timed(header, duration) {
    const offset = String.fromCharCode(...header.subarray(4, 8)) === "tkhd" ? 28 : 24;
    if (duration < 0xffffffff) {
      const copy = new Uint8Array(header);
      view(copy).setUint32(offset, duration);
      return copy;
    }
    const wide = new Uint8Array(header.length + 12);
    wide.set(header.subarray(0, 12));
    view(wide).setUint32(0, wide.length);
    wide[8] = 1;
    wide.set(header.subarray(12, 16), 16);
    wide.set(header.subarray(16, offset), 24);
    view(wide).setBigUint64(offset + 8, BigInt(duration));
    wide.set(header.subarray(offset + 4), offset + 16);
    return wide;
  }

  const top = mp4Boxes(init);
  const ftyp = get(top, "ftyp");
  const movie = children(get(top, "moov"));
  const mvhd = new Uint8Array(get(movie, "mvhd"));
  const scale = view(mvhd).getUint32(20);
  const tracks = new Map();
  // stts ve ctts aynı değerdeki ardışık örnekleri tek satırda saklar.
  function countRun(rows, n) {
    if (rows.at(-1) === n) rows[rows.length - 2]++;
    else rows.push(1, n);
  }
  const payload = [];
  let length = 0;
  for (const source of [{ init, fragments }, ...additional]) {
    const movie = children(get(mp4Boxes(source.init), "moov"));
    const defaults = new Map();
    for (const b of children(get(movie, "mvex"))) {
      if (b.name === "trex") defaults.set(view(b.bytes).getUint32(12), view(b.bytes));
    }
    const localTracks = new Map();
    for (const b of movie.filter(b => b.name === "trak")) {
      const trak = children(b.bytes);
      const tkhd = get(trak, "tkhd");
      const mdia = children(get(trak, "mdia"));
      const mdhd = get(mdia, "mdhd");
      const minf = children(get(mdia, "minf"));
      const stsd = get(children(get(minf, "stbl")), "stsd");
      const originalId = view(tkhd).getUint32(20);
      const header = new Uint8Array(tkhd);
      const id = tracks.has(originalId) ? Math.max(...tracks.keys()) + 1 : originalId;
      view(header).setUint32(20, id);
      // fMP4 init içindeki edit, B-karelerinin kodlama gecikmesini
      // medya zamanından çıkarır. Ayrı listeler ortak HLS başlangıcına hizalanır.
      let shift = 0;
      const edts = get(trak, "edts");
      if (edts) {
        const elst = get(children(edts), "elst");
        if (elst) {
          const edit = view(elst);
          const wide = elst[8] === 1;
          const movieScale = view(get(movie, "mvhd")).getUint32(20);
          const trackScale = view(mdhd).getUint32(20);
          for (let n=0; n<edit.getUint32(12); n++) {
            const at=16+n*(wide ? 20 : 12);
            const duration=wide ? Number(edit.getBigUint64(at)) : edit.getUint32(at);
            const time=wide ? Number(edit.getBigInt64(at+8)) : edit.getInt32(at+4);
            if (time >= 0) { shift -= time; break; }
            if (!additional.length) shift += Math.round(duration*trackScale/movieScale);
          }
        }
      }
      tracks.set(id, {
        shift, tkhd: header, mdhd, mdia, minf, stsd, scale: view(mdhd).getUint32(20),
        sizes: [], times: [], offsets: [], sync: [], chunks: [], mapping: [], duration: 0, firstPts: Infinity, lastPts: -Infinity
      });
      localTracks.set(originalId, tracks.get(id));
    }

    for (const boxes of source.fragments) {
      for (const moof of boxes.filter(b => b.name === "moof")) {
        let previousEnd;
        for (const traf of children(moof.bytes).filter(b => b.name === "traf")) {
          const fields = children(traf.bytes);
          const head = view(get(fields, "tfhd"));
          const id = head.getUint32(12);
          const t = localTracks.get(id);
          const trex = defaults.get(id);
          const flags = head.getUint32(8) & 0xffffff;
          let pos = 16;
          let base = flags & 0x20000 ? moof.at : (previousEnd ?? moof.at);
          if (flags & 1) {
            base = Number(head.getBigUint64(pos));
            pos += 8;
          }
          // Örnek alanları önce trun, sonra tfhd, en son trex'ten gelir.
          const field = (bit, offset) => {
            if (!(flags & bit)) return trex.getUint32(offset);
            pos += 4;
            return head.getUint32(pos - 4);
          };
          const desc = field(2, 16);
          const duration = field(8, 20);
          const size = field(16, 24);
          const sampleFlags = field(32, 28);
          if (t.start == null) {
            const tfdt = get(fields, "tfdt");
            t.start = !tfdt ? 0 : tfdt[8] ? Number(view(tfdt).getBigUint64(12)) : view(tfdt).getUint32(12);
          }
          let cursor = base;
          for (const trun of fields.filter(b => b.name === "trun")) {
            const run = view(trun.bytes);
            const f = run.getUint32(8) & 0xffffff;
            const count = run.getUint32(12);
            let p = 16;
            const read = () => { p += 4; return run.getUint32(p - 4); };
            if (f & 1) cursor = base + (read() | 0);
            const first = f & 4 ? read() : sampleFlags;
            let bytes = 0;
            for (let i = 0; i < count; i++) {
              const dt = f & 256 ? read() : duration;
              const n = f & 512 ? read() : size;
              const properties = f & 1024 ? read() : i ? sampleFlags : first;
              const cts = f & 2048 ? read() : 0;
              if (!n || !dt) throw Error("Eksik MP4 örneği.");
              bytes += n;
              const offset = trun.bytes[8] === 1 ? cts | 0 : cts;
              t.firstPts = Math.min(t.firstPts, t.duration + offset);
              t.lastPts = Math.max(t.lastPts, t.duration + offset + dt);
              t.duration += dt;
              t.sizes.push(n);
              if (!(properties & 0x10000)) t.sync.push(t.sizes.length);
              countRun(t.times, dt);
              countRun(t.offsets, offset);
            }
            if (!count) continue;
            const source = boxes.find(b => b.blob && b.at <= cursor && cursor + bytes <= b.at + b.blob.size);
            if (!source) throw Error("MP4 örnekleri veri sınırını aşıyor.");
            payload.push(source.blob.slice(cursor - source.at, cursor - source.at + bytes));
            t.chunks.push(length);
            if (t.mapping.at(-2) !== count || t.mapping.at(-1) !== desc) {
              t.mapping.push(t.chunks.length, count, desc);
            }
            length += bytes;
            cursor += bytes;
          }
          previousEnd = cursor;
        }
      }
    }

  }
  view(mvhd).setUint32(mvhd.length - 4, Math.max(...tracks.keys()) + 1);
  const table = (name, rows, width, version = 0) =>
    box(name, words([version << 24, rows.length / width]), words(rows));
  const origin = Math.min(...Array.from(tracks.values(), t => (t.start + t.shift + t.firstPts) / t.scale));
  let movieDuration = 0;
  for (const t of tracks.values()) {
    if (!t.duration) throw Error("MP4 izi boş.");
    // stts parçalar arası kesintileri kaldırır. İlk ses/görüntü farkını
    // kaybetmemek için geç başlayan izin önüne boş bir edit ekliyoruz.
    // B kareleri yüzünden ilk sunum zamanı ilk çözme zamanından farklıdır.
    // Edit sıfırdan başlarsa QuickTime son kareleri izin dışında bırakır.
    t.delay = Math.round(((t.start + t.shift + t.firstPts) / t.scale - origin) * scale);
    t.span = Math.round((t.lastPts - t.firstPts) * scale / t.scale);
    movieDuration = Math.max(movieDuration, t.delay + t.span);
  }
  function makeTrack(t, start) {
    const co64 = new Uint8Array(t.chunks.length * 8);
    const offsets = view(co64);
    t.chunks.forEach((n, i) => offsets.setBigUint64(8 * i, BigInt(start + n)));
    const tables = [t.stsd, table("stts", t.times, 2)];
    if (t.offsets.length > 2 || t.offsets[1]) {
      tables.push(table("ctts", t.offsets, 2, t.offsets.some(n => n < 0) ? 1 : 0));
    }
    if (t.sync.length !== t.sizes.length) tables.push(table("stss", t.sync, 1));
    tables.push(box("stsz", words([0, 0, t.sizes.length]), words(t.sizes)),
      table("stsc", t.mapping, 3), box("co64", words([0, t.chunks.length]), co64));
    const minf = box("minf", ...t.minf.filter(b => b.name !== "stbl").map(b => b.bytes), box("stbl", ...tables));
    const mdia = box("mdia", timed(t.mdhd, t.duration), get(t.mdia, "hdlr"), minf);
    const entries = t.delay ? [t.delay, -1, 65536] : [];
    entries.push(t.span, t.firstPts, 65536);
    const edits = box("edts", table("elst", entries, 3));
    return box("trak", timed(t.tkhd, t.span + t.delay), edits, mdia);
  }
  // co64 sabit genişlikli. İlk geçişte moov boyunu, ikincide mutlak
  // dosya konumlarını hesaplayarak oynatıcıya dizini en başta sunuyoruz.
  const makeMovie = start => box("moov", timed(mvhd, movieDuration),
    ...Array.from(tracks.values(), t => makeTrack(t, start)));
  const mdat = length + 8 <= 0xffffffff ? words([length + 8, 0x6d646174]) : words([1, 0x6d646174, 0, 0]);
  if (mdat.length === 16) view(mdat).setBigUint64(8, BigInt(length + 16));
  const start = ftyp.length + makeMovie(0).length + mdat.length;
  return new Blob([ftyp, makeMovie(start), mdat, ...payload], { type: "video/mp4" });
}
