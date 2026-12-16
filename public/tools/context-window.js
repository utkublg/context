// Context window checker (/tools/context-window). Estimates tokens for pasted text or dropped
// files, in this browser tab, and shows which models' context windows it fits in. Nothing is sent
// anywhere. The model list is in the page (#cw-models), written by the server.
(() => {
  const $ = (id) => document.getElementById(id);
  const text = $("cw-text"), files = $("cw-files"), out = $("cw-out"), rows = $("cw-rows");
  const models = JSON.parse($("cw-models").textContent);
  let fileText = "";
  let fileNote = "";
  const initialRows = rows.innerHTML;

  // About 4 characters a token for English and code; scripts like Chinese, Japanese and Korean
  // are closer to 1 a character. Real tokenizers differ by model, so this is an estimate.
  function estimate(s) {
    const wide = (s.match(/[぀-ヿ㐀-鿿가-힯豈-﫿]/g) || []).length;
    return Math.round((s.length - wide) / 4 + wide * 1.1);
  }
  const fmt = (n) => n >= 1e6 ? `${+(n / 1e6).toFixed(n % 1e6 ? 2 : 0)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(n);

  function update() {
    const all = text.value + (fileText ? "\n" + fileText : "");
    const tokens = estimate(all);
    const words = (all.match(/\S+/g) || []).length;
    $("cw-tokens").textContent = tokens.toLocaleString();
    $("cw-detail").textContent = `${all.length.toLocaleString()} characters · ${words.toLocaleString()} words${fileNote ? " · " + fileNote : ""}`;
    out.hidden = !all.trim();
    if (!all.trim()) { rows.innerHTML = initialRows; return; }
    rows.textContent = "";
    for (const m of models) {
      const used = tokens / m.limit;
      const tr = document.createElement("tr");
      const name = document.createElement("td");
      const b = document.createElement("b"); b.textContent = m.name;
      const v = document.createElement("span"); v.className = "muted"; v.textContent = " " + m.vendor;
      name.append(b, v);
      const size = document.createElement("td"); size.className = "n"; size.textContent = fmt(m.context);
      const fit = document.createElement("td");
      const bar = document.createElement("div"); bar.className = "cw-bar";
      const fill = document.createElement("span"); fill.style.width = Math.min(100, used * 100).toFixed(1) + "%";
      fill.className = used > 1 ? "over" : used > 0.8 ? "tight" : "";
      bar.append(fill);
      const label = document.createElement("small");
      label.textContent = used > 1 ? `Too big: ${Math.round(used * 100)}% of the window` : used > 0.8 ? `Fits, barely: ${Math.round(used * 100)}%, little room left for the reply` : `Fits: ${Math.max(1, Math.round(used * 100))}% of the window`;
      fit.append(bar, label);
      tr.append(name, size, fit);
      rows.append(tr);
    }
  }

  async function readFiles(list) {
    const parts = [], names = [];
    for (const f of list) {
      if (f.size > 50 * 1024 * 1024) { names.push(`${f.name} skipped (over 50 MB)`); continue; }
      const t = await f.text();
      if (/\u0000/.test(t.slice(0, 2000))) { names.push(`${f.name} skipped (not a text file)`); continue; }
      parts.push(t);
      names.push(f.name);
    }
    fileText = parts.join("\n");
    fileNote = names.length ? `files: ${names.join(", ")}` : "";
    update();
  }

  let timer;
  text.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(update, 120); });
  files.addEventListener("change", () => readFiles([...files.files]));
  const drop = $("cw-drop");
  drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
  drop.addEventListener("dragleave", () => drop.classList.remove("over"));
  drop.addEventListener("drop", (e) => { e.preventDefault(); drop.classList.remove("over"); readFiles([...e.dataTransfer.files]); });
  $("cw-clear").addEventListener("click", () => { text.value = ""; files.value = ""; fileText = ""; fileNote = ""; update(); });
  update();
})();
