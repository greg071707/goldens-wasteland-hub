/* GW Assistant chat UI. Shared by the local app page and the staff-only tab on the GW hub.
   window.GWAssistant.mount(rootEl, { base, token, onUnpaired, pairHelp }) */
(() => {
  "use strict";

  const TOOL_LABEL = {
    list_dir: (a) => `Looked in ${a.path && a.path !== "." ? a.path : "the work folder"}`,
    read_file: (a) => `Read ${a.path}`,
    search_files: (a) => `Searched for “${a.pattern}”${a.path && a.path !== "." ? " in " + a.path : ""}`,
    find_files: (a) => `Found files named ${a.glob}`,
    write_file: (a) => `Wrote ${a.path}`,
    edit_file: (a) => `Edited ${a.path}`,
    run_command: (a) => `Ran ${short(a.command, 70)}`,
    remember: () => "Saved a note",
    search_knowledge: (a) => `Looked up “${a.query}” in the GW notes`,
    read_knowledge: (a) => `Read the GW notes: ${a.name}`,
  };
  const STARTERS = [
    "What's in this folder? Give me a quick tour.",
    "Find where the chat commands are registered and list them.",
    "Check the XML files here for mistakes.",
    "What plugins are built but not installed yet?",
    "Explain this error and fix it: ",
  ];

  function short(s, n) { s = String(s || ""); return s.length > n ? s.slice(0, n - 1) + "…" : s; }
  function el(tag, props, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === "class") e.className = v;
      else if (k === "text") e.textContent = v;
      else if (k === "html") e.innerHTML = v;
      else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v === true ? "" : v);
    }
    for (const k of kids.flat()) if (k != null && k !== false) e.append(k);
    return e;
  }
  function esc(s) { return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }

  // Small, safe markdown: everything is escaped first, then a few patterns are turned back on.
  function md(src) {
    const blocks = [];
    let s = String(src || "").replace(/```([\w+-]*)\n?([\s\S]*?)```/g, (_, lang, code) => {
      blocks.push({ lang, code: code.replace(/\n$/, "") });
      return `\u0000${blocks.length - 1}\u0000`;
    });
    s = esc(s);
    const inline = (t) => t
      .replace(/`([^`\n]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")
      .replace(/(^|[\s(])\*([^*\n]+)\*/g, "$1<em>$2</em>")
      .replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
    const out = [];
    let list = null;
    const closeList = () => { if (list) { out.push(`</${list}>`); list = null; } };
    for (const line of s.split("\n")) {
      let m;
      if ((m = line.match(/^\u0000(\d+)\u0000$/))) { closeList(); out.push(line); continue; }
      if ((m = line.match(/^(#{1,4})\s+(.*)$/))) { closeList(); out.push(`<h4>${inline(m[2])}</h4>`); continue; }
      if ((m = line.match(/^\s*[-*•]\s+(.*)$/))) { if (list !== "ul") { closeList(); out.push("<ul>"); list = "ul"; } out.push(`<li>${inline(m[1])}</li>`); continue; }
      if ((m = line.match(/^\s*\d+[.)]\s+(.*)$/))) { if (list !== "ol") { closeList(); out.push("<ol>"); list = "ol"; } out.push(`<li>${inline(m[1])}</li>`); continue; }
      closeList();
      out.push(line.trim() ? `<p>${inline(line)}</p>` : "");
    }
    closeList();
    let html = out.join("");
    html = html.replace(/\u0000(\d+)\u0000/g, (_, i) => {
      const b = blocks[+i];
      return `<div class="gwa-code"><div class="gwa-code-bar"><span>${esc(b.lang || "code")}</span><button type="button" class="gwa-copy">Copy</button></div><pre><code>${esc(b.code)}</code></pre></div>`;
    });
    return html;
  }

  function mount(root, opts) {
    const o = Object.assign({ base: "", token: "" }, opts || {});
    let since = 0, chatId = null, status = null, timer = null, lastTool = null, offline = false, failures = 0;

    async function api(path, body) {
      const init = { method: body ? "POST" : "GET", headers: { "X-GW-Token": o.token } };
      if (body) { init.headers["Content-Type"] = "application/json"; init.body = JSON.stringify(body); }
      const res = await fetch(o.base + path, init);
      if (res.status === 401) { const e = new Error("unpaired"); e.unpaired = true; throw e; }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
      return data;
    }

    // ---------- layout ----------
    const chatList = el("ul", { class: "gwa-chats" });
    const modelSel = el("select", { class: "gwa-input", "aria-label": "Model", onchange: () => save({ model: modelSel.value }) });
    const folderIn = el("input", { class: "gwa-input", "aria-label": "Work folder", spellcheck: "false" });
    const folderBtn = el("button", { type: "button", class: "gwa-btn ghost small", text: "Change", onclick: () => save({ folder: folderIn.value }) });
    const autoBox = el("input", { type: "checkbox", onchange: () => save({ auto: autoBox.checked }) });
    const dot = el("span", { class: "gwa-dot" });
    const connText = el("span", { text: "Connecting…" });
    const side = el("aside", { class: "gwa-side" },
      el("button", { type: "button", class: "gwa-btn wide", text: "+ New chat", onclick: () => act("/api/chats/new").then(() => resetView()) }),
      el("h5", { text: "Chats" }), chatList,
      el("details", { class: "gwa-settings" },
        el("summary", { text: "Settings" }),
        el("label", { text: "Model" }), modelSel,
        el("label", { text: "Work folder" }), el("div", { class: "gwa-row" }, folderIn, folderBtn),
        el("label", { class: "gwa-check" }, autoBox, " Don't ask before edits and commands"),
      ),
      el("p", { class: "gwa-conn" }, dot, connText),
    );
    const log = el("div", { class: "gwa-log", "aria-live": "polite" });
    const box = el("textarea", { class: "gwa-box", rows: "2", placeholder: "Ask anything… Enter sends, Shift+Enter makes a new line." });
    const sendBtn = el("button", { type: "button", class: "gwa-btn", text: "Send", onclick: send });
    const stopBtn = el("button", { type: "button", class: "gwa-btn ghost", text: "Stop", hidden: true, onclick: () => act("/api/stop") });
    const working = el("div", { class: "gwa-working", hidden: true }, el("span", { class: "gwa-spin" }), el("span", { text: "Working…" }));
    const title = el("h3", { class: "gwa-title", text: "New chat" });
    const main = el("section", { class: "gwa-main" },
      el("div", { class: "gwa-head" }, title, el("span", { class: "gwa-sub" })),
      log, working,
      el("div", { class: "gwa-compose" }, box, el("div", { class: "gwa-actions" }, stopBtn, sendBtn)),
    );
    const offlinePanel = el("div", { class: "gwa-offline", hidden: true });
    const app = el("div", { class: "gwa" }, side, main);
    root.replaceChildren(app, offlinePanel);

    box.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } });
    box.addEventListener("input", () => { box.style.height = "auto"; box.style.height = Math.min(box.scrollHeight, 260) + "px"; });
    log.addEventListener("click", (e) => {
      const b = e.target.closest(".gwa-copy");
      if (b) { navigator.clipboard?.writeText(b.closest(".gwa-code").querySelector("code").textContent); b.textContent = "Copied"; setTimeout(() => (b.textContent = "Copy"), 1500); }
    });

    function act(path, body) { return api(path, body || {}).then((r) => { poll(true); return r; }).catch(showErr); }
    function showErr(e) { if (e.unpaired) return goOffline(true); add(el("div", { class: "gwa-msg gwa-error", text: e.message })); }
    async function save(s) {
      try { await api("/api/settings", s); poll(true); }
      catch (e) { showErr(e); }
    }
    async function send() {
      const text = box.value.trim();
      if (!text || status?.busy) return;
      box.value = ""; box.style.height = "";
      try { await api("/api/send", { text }); poll(true); } catch (e) { box.value = text; showErr(e); }
    }

    function add(node) {
      const near = log.scrollHeight - log.scrollTop - log.clientHeight < 120;
      log.append(node);
      if (near) log.scrollTop = log.scrollHeight;
      return node;
    }
    function resetView() { since = 0; log.replaceChildren(); lastTool = null; }
    function starters() {
      return el("div", { class: "gwa-empty" },
        el("h3", { text: "What are we working on?" }),
        el("p", { class: "gwa-sub", text: "It can read and search your files, edit them and run commands. It asks before changing anything." }),
        el("div", { class: "gwa-chips" }, STARTERS.map((t) => el("button", { type: "button", class: "gwa-chip", text: t, onclick: () => { box.value = t; box.focus(); } }))),
      );
    }

    function renderEvent(e) {
      log.querySelector(".gwa-empty")?.remove();
      if (e.kind === "user") return add(el("div", { class: "gwa-msg gwa-user", text: e.text }));
      if (e.kind === "assistant") return add(el("div", { class: "gwa-msg gwa-bot", html: md(e.text) }));
      if (e.kind === "thinking") return add(el("details", { class: "gwa-think" }, el("summary", { text: "Thinking" }), el("p", { text: e.text })));
      if (e.kind === "tool") {
        const label = (TOOL_LABEL[e.name] || ((a) => e.name))(e.args || {});
        const body = el("pre", { class: "gwa-result", text: "…" });
        lastTool = add(el("details", { class: "gwa-tool" }, el("summary", {}, el("span", { class: "gwa-ico", text: "›" }), label), body));
        return lastTool;
      }
      if (e.kind === "result") {
        if (lastTool) {
          lastTool.querySelector(".gwa-result").textContent = e.text;
          if (/^ERROR|declined/.test(e.text)) lastTool.classList.add("bad");
        } else add(el("pre", { class: "gwa-result", text: e.text }));
        return;
      }
      if (e.kind === "approve") return add(approvalCard(e));
      add(el("div", { class: `gwa-msg gwa-${e.kind === "error" ? "error" : "info"}`, text: e.text }));
    }

    function approvalCard(e) {
      const detail = el("pre", { class: "gwa-diff" });
      for (const line of String(e.detail || "").split("\n")) {
        detail.append(el("span", { class: line.startsWith("+ ") ? "add" : line.startsWith("- ") ? "del" : "", text: line + "\n" }));
      }
      const buttons = el("div", { class: "gwa-row" });
      const card = el("div", { class: "gwa-approve" }, el("strong", { text: e.text + "?" }), detail, buttons);
      const mark = (ok, always) => {
        buttons.replaceChildren(el("em", { text: ok ? (always ? "Allowed, and it won't ask again until you turn asking back on in Settings" : "Allowed") : "Declined" }));
        card.classList.add(ok ? "ok" : "no");
      };
      const decide = (ok, always) => { api("/api/approve", { id: e.approval, ok, always }).catch(showErr); mark(ok, always); };
      if (e.answered != null) mark(e.answered); // already answered (history)
      else buttons.append(
        el("button", { type: "button", class: "gwa-btn", text: "Allow", onclick: () => decide(true) }),
        el("button", { type: "button", class: "gwa-btn ghost", text: "Decline", onclick: () => decide(false) }),
        el("button", { type: "button", class: "gwa-btn ghost small", text: "Allow all", title: "Stop asking until you turn it back on in Settings", onclick: () => decide(true, true) }),
      );
      return card;
    }

    function renderStatus(s) {
      status = s;
      dot.className = "gwa-dot on";
      connText.textContent = `${s.server} · ${short(s.model, 28)}`;
      if (document.activeElement !== modelSel) {
        modelSel.replaceChildren(...(s.models.length ? s.models : [s.model]).map((m) => el("option", { value: m, text: m, selected: m === s.model })));
      }
      if (document.activeElement !== folderIn) folderIn.value = s.folder;
      autoBox.checked = s.auto;
      main.querySelector(".gwa-sub").textContent = s.folder;
      working.hidden = !s.busy; stopBtn.hidden = !s.busy; sendBtn.disabled = s.busy;
      chatList.replaceChildren(...s.chats.map((c) => el("li", { class: c.id === s.chat.id ? "on" : "" },
        el("button", { type: "button", class: "gwa-chatbtn", text: c.title || "New chat", title: c.title, onclick: () => act("/api/chats/open", { id: c.id }) }),
        el("button", { type: "button", class: "gwa-del", text: "×", "aria-label": "Delete chat", onclick: () => { if (confirm("Delete this chat?")) act("/api/chats/delete", { id: c.id }); } }),
      )));
      title.textContent = s.chat.title || "New chat";
    }

    function goOffline(unpaired) {
      offline = true;
      app.hidden = true;
      offlinePanel.hidden = false;
      dot.className = "gwa-dot";
      if (unpaired && o.onUnpaired) o.onUnpaired();
      offlinePanel.replaceChildren(o.pairHelp ? o.pairHelp(unpaired) : el("p", { text: unpaired ? "This page isn't paired with the assistant." : "The assistant stopped. Start it again in Terminal." }));
    }

    async function poll(now) {
      clearTimeout(timer);
      try {
        const r = await api(`/api/poll?since=${chatId ? since : 0}&chat=${encodeURIComponent(chatId || "")}`);
        failures = 0;
        if (offline) { offline = false; app.hidden = false; offlinePanel.hidden = true; }
        if (r.status.chat.id !== chatId) { chatId = r.status.chat.id; resetView(); if (r.reset) { /* server sent full history */ } }
        renderStatus(r.status);
        for (const e of r.events) { renderEvent(e); since = e.id + 1; }
        if (!log.children.length) log.append(starters());
      } catch (e) {
        if (e.unpaired) return goOffline(true);
        if (++failures >= 2) goOffline(false);
      }
      timer = setTimeout(poll, status?.busy ? 500 : offline ? 4000 : 1500);
    }
    poll(true);
    return { stop: () => clearTimeout(timer), refresh: () => poll(true) };
  }

  window.GWAssistant = { mount, md };
})();
