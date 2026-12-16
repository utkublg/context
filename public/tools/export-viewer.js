// ChatGPT export viewer (/tools/chatgpt-export-viewer). Everything happens in this browser tab:
// the file is read here and never uploaded. Reads the export .zip (or conversations.json), lists
// the chats, shows one, and downloads them as Markdown.
(() => {
  const $ = (id) => document.getElementById(id);
  const drop = $("ev-drop"), input = $("ev-file"), status = $("ev-status"), app = $("ev-app");
  const list = $("ev-list"), view = $("ev-view"), search = $("ev-search"), summary = $("ev-summary");
  let chats = [];
  let shown = null;

  // --- Reading the zip (central directory, stored or deflated entries) -------------------
  async function inflate(bytes) {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  async function unzipJson(buf) {
    const dv = new DataView(buf);
    let eocd = -1;
    for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 65557); i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error("This doesn't look like a zip file.");
    const count = dv.getUint16(eocd + 10, true);
    let p = dv.getUint32(eocd + 16, true);
    const files = [];
    const dec = new TextDecoder();
    for (let n = 0; n < count; n++) {
      if (dv.getUint32(p, true) !== 0x02014b50) throw new Error("The zip file looks damaged.");
      const method = dv.getUint16(p + 10, true);
      const size = dv.getUint32(p + 20, true);
      const nameLen = dv.getUint16(p + 28, true), extraLen = dv.getUint16(p + 30, true), commentLen = dv.getUint16(p + 32, true);
      const local = dv.getUint32(p + 42, true);
      const name = dec.decode(new Uint8Array(buf, p + 46, nameLen));
      p += 46 + nameLen + extraLen + commentLen;
      if (!/(^|\/)conversations(-\d+)?\.json$/i.test(name)) continue;
      if (size === 0xffffffff || local === 0xffffffff) throw new Error("This export is too big to open here (over 4 GB).");
      const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
      const data = new Uint8Array(buf, start, size);
      if (method === 0) files.push(dec.decode(data));
      else if (method === 8) files.push(dec.decode(await inflate(data)));
      else throw new Error("This zip uses a compression method the viewer can't read.");
    }
    if (!files.length) throw new Error("No conversations.json in this zip. Is it a ChatGPT data export?");
    return files;
  }

  // --- Turning ChatGPT's format into plain chats -------------------------------------------
  const textOf = (content) => {
    if (!content) return "";
    if (Array.isArray(content.parts)) {
      return content.parts.map((part) => (typeof part === "string" ? part : part && part.content_type === "image_asset_pointer" ? "[image]" : part && typeof part.text === "string" ? part.text : "")).join("\n").trim();
    }
    if (typeof content.text === "string") return content.text.trim();
    return "";
  };
  function toChat(c) {
    const mapping = c.mapping || {};
    let id = c.current_node;
    if (!id || !mapping[id]) {
      // No current branch recorded: take the newest message without children.
      id = Object.keys(mapping).filter((k) => !(mapping[k].children || []).length).sort((a, b) => ((mapping[b].message || {}).create_time || 0) - ((mapping[a].message || {}).create_time || 0))[0];
    }
    const messages = [];
    const seen = new Set();
    while (id && mapping[id] && !seen.has(id)) {
      seen.add(id);
      const m = mapping[id].message;
      if (m && m.author && (m.author.role === "user" || m.author.role === "assistant") && !(m.metadata && m.metadata.is_visually_hidden_from_conversation)) {
        const text = textOf(m.content);
        if (text) messages.push({ role: m.author.role, text, time: m.create_time || null });
      }
      id = mapping[id].parent;
    }
    messages.reverse();
    const title = (c.title || "Untitled chat").trim() || "Untitled chat";
    return { title, created: c.create_time || null, updated: c.update_time || c.create_time || null, messages, lower: (title + "\n" + messages.map((m) => m.text).join("\n")).toLowerCase() };
  }

  const day = (t) => (t ? new Date(t * 1000).toISOString().slice(0, 10) : "");
  const markdown = (chat) =>
    `# ${chat.title}\n\n${chat.created ? `Started ${day(chat.created)}\n\n` : ""}` +
    chat.messages.map((m) => `## ${m.role === "user" ? "You" : "ChatGPT"}\n\n${m.text}\n`).join("\n");
  const fileName = (chat, i) => `${day(chat.updated) || "undated"} ${chat.title}`.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 90) + (i === undefined ? "" : ` (${i + 1})`) + ".md";

  function download(name, blob) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  // A zip with stored (uncompressed) Markdown files: one per chat.
  const crcTable = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  const crc32 = (b) => { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = crcTable[(c ^ b[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  function zip(files) {
    const enc = new TextEncoder(), parts = [], central = [];
    let offset = 0;
    for (const f of files) {
      const name = enc.encode(f.name), data = enc.encode(f.text), crc = crc32(data);
      const head = new DataView(new ArrayBuffer(30));
      head.setUint32(0, 0x04034b50, true); head.setUint16(4, 20, true); head.setUint16(6, 0x0800, true);
      head.setUint32(14, crc, true); head.setUint32(18, data.length, true); head.setUint32(22, data.length, true); head.setUint16(26, name.length, true);
      const cen = new DataView(new ArrayBuffer(46));
      cen.setUint32(0, 0x02014b50, true); cen.setUint16(4, 20, true); cen.setUint16(6, 20, true); cen.setUint16(8, 0x0800, true);
      cen.setUint32(16, crc, true); cen.setUint32(20, data.length, true); cen.setUint32(24, data.length, true); cen.setUint16(28, name.length, true); cen.setUint32(42, offset, true);
      parts.push(head, name, data);
      central.push(cen, name);
      offset += 30 + name.length + data.length;
    }
    const size = central.reduce((n, p) => n + p.byteLength, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true); end.setUint32(12, size, true); end.setUint32(16, offset, true);
    return new Blob([...parts, ...central, end], { type: "application/zip" });
  }

  // --- The page --------------------------------------------------------------------------
  function render() {
    const q = search.value.trim().toLowerCase();
    const found = q ? chats.filter((c) => c.lower.includes(q)) : chats;
    list.textContent = "";
    for (const chat of found.slice(0, 500)) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "ev-item" + (chat === shown ? " on" : "");
      const t = document.createElement("b"); t.textContent = chat.title;
      const s = document.createElement("span"); s.textContent = `${day(chat.updated)} · ${chat.messages.length} messages`;
      b.append(t, s);
      b.addEventListener("click", () => show(chat));
      list.append(b);
    }
    $("ev-count").textContent = q ? `${found.length} of ${chats.length} chats match` : `${chats.length} chats`;
    if (found.length > 500) {
      const more = document.createElement("p"); more.className = "muted"; more.textContent = `Showing the newest 500. Search to find older ones.`; list.append(more);
    }
  }
  function show(chat) {
    shown = chat;
    view.textContent = "";
    const h = document.createElement("h2"); h.textContent = chat.title;
    const meta = document.createElement("p"); meta.className = "muted"; meta.textContent = `Started ${day(chat.created) || "unknown"} · ${chat.messages.length} messages`;
    const dl = document.createElement("button"); dl.type = "button"; dl.className = "btn btn-ghost btn-small"; dl.textContent = "Download this chat (.md)";
    dl.addEventListener("click", () => download(fileName(chat), new Blob([markdown(chat)], { type: "text/markdown" })));
    view.append(h, meta, dl);
    for (const m of chat.messages) {
      const d = document.createElement("div"); d.className = "ev-msg " + m.role;
      const who = document.createElement("b"); who.textContent = m.role === "user" ? "You" : "ChatGPT";
      const p = document.createElement("div"); p.textContent = m.text;
      d.append(who, p);
      view.append(d);
    }
    render();
    view.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  async function open(file) {
    status.textContent = `Reading ${file.name}…`;
    status.hidden = false;
    try {
      const buf = await file.arrayBuffer();
      const isZip = new DataView(buf).getUint32(0, true) === 0x04034b50;
      const texts = isZip ? await unzipJson(buf) : [new TextDecoder().decode(buf)];
      const raw = texts.flatMap((t) => { const j = JSON.parse(t); return Array.isArray(j) ? j : Array.isArray(j.conversations) ? j.conversations : []; });
      chats = raw.map(toChat).filter((c) => c.messages.length).sort((a, b) => (b.updated || 0) - (a.updated || 0));
      if (!chats.length) throw new Error("No chats found in this file. Is it a ChatGPT data export?");
      const first = chats[chats.length - 1].created, last = chats[0].updated;
      summary.textContent = `${chats.length} chats and ${chats.reduce((n, c) => n + c.messages.length, 0).toLocaleString()} messages, from ${day(first)} to ${day(last)}.`;
      status.hidden = true;
      app.hidden = false;
      shown = null;
      view.textContent = "Pick a chat to read it.";
      render();
    } catch (e) {
      status.textContent = e instanceof SyntaxError ? "That file isn't valid JSON. Use the .zip from ChatGPT's export, or the conversations.json inside it." : e.message || "Couldn't read that file.";
    }
  }

  input.addEventListener("change", () => input.files[0] && open(input.files[0]));
  drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
  drop.addEventListener("dragleave", () => drop.classList.remove("over"));
  drop.addEventListener("drop", (e) => { e.preventDefault(); drop.classList.remove("over"); if (e.dataTransfer.files[0]) open(e.dataTransfer.files[0]); });
  let timer;
  search.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(render, 150); });
  $("ev-all-md").addEventListener("click", () => download("chatgpt-chats.md", new Blob([chats.map(markdown).join("\n---\n\n")], { type: "text/markdown" })));
  $("ev-all-zip").addEventListener("click", () => {
    const names = new Map();
    download("chatgpt-chats-markdown.zip", zip(chats.map((c) => {
      let name = fileName(c);
      const n = names.get(name) || 0;
      names.set(name, n + 1);
      if (n) name = fileName(c, n);
      return { name: name, text: markdown(c) };
    })));
  });
})();
