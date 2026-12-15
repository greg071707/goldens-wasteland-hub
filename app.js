(() => {
  var ApiError = class extends Error {
    constructor(status, message, data = null) {
      super(message);
      this.status = status;
      this.data = data;
    }
  };
  function createHttpApi({ baseUrl, getToken }) {
    const base = String(baseUrl || "").replace(/\/+$/, "");
    async function call(method, path, body, staff = false) {
      const headers = {};
      if (body !== void 0) headers["Content-Type"] = "application/json";
      if (staff) {
        const token2 = getToken();
        if (token2) headers.Authorization = `Bearer ${token2}`;
      }
      let res;
      try {
        res = await fetch(base + path, { method, headers, body: body === void 0 ? void 0 : JSON.stringify(body) });
      } catch {
        throw new ApiError(0, "Can't reach the server right now. Try again in a minute.");
      }
      let data = null;
      try {
        data = await res.json();
      } catch {
        data = null;
      }
      if (!res.ok) throw new ApiError(res.status, data?.error || `The server answered ${res.status}. Try again in a minute.`, data);
      return data;
    }
    const sid = (id) => encodeURIComponent(id);
    return {
      demo: false,
      getPublic: () => call("GET", "/api/public"),
      submitSuggestion: (input) => call("POST", "/api/suggestions", input),
      me: () => call("GET", "/api/me", void 0, true),
      adminState: () => call("GET", "/api/admin/state", void 0, true),
      saveSeason: (doc, version) => call("PUT", "/api/admin/season", { doc, version }, true),
      patchSuggestion: (id, patch) => call("PATCH", `/api/admin/suggestions/${sid(id)}`, patch, true),
      deleteSuggestion: (id) => call("DELETE", `/api/admin/suggestions/${sid(id)}`, void 0, true),
      suggestionToChecklist: (id, sectionId) => call("POST", `/api/admin/suggestions/${sid(id)}/to-checklist`, sectionId ? { sectionId } : {}, true),
      saveDonations: (donations) => call("PUT", "/api/admin/donations", donations, true),
      listKeys: () => call("GET", "/api/admin/keys", void 0, true),
      createKey: (label, access) => call("POST", "/api/admin/keys", { label, access }, true),
      revokeKey: (id) => call("DELETE", `/api/admin/keys/${sid(id)}`, void 0, true),
      listDumps: (tag) => call("GET", `/api/admin/dumps${tag ? `?tag=${encodeURIComponent(tag)}` : ""}`, void 0, true),
      getDump: (id) => call("GET", `/api/admin/dumps/${sid(id)}`, void 0, true),
      postDump: (dump) => call("POST", "/api/admin/dumps", dump, true),
      deleteDump: (id) => call("DELETE", `/api/admin/dumps/${sid(id)}`, void 0, true),
      listPolls: () => call("GET", "/api/polls"),
      vote: (id, option) => call("POST", `/api/polls/${sid(id)}/vote`, { option }),
      adminPolls: () => call("GET", "/api/admin/polls", void 0, true),
      createPoll: (poll) => call("POST", "/api/admin/polls", poll, true),
      updatePoll: (id, patch) => call("PATCH", `/api/admin/polls/${sid(id)}`, patch, true),
      deletePoll: (id) => call("DELETE", `/api/admin/polls/${sid(id)}`, void 0, true),
      apiUrl: base,
      loginUrl: () => `${base}/auth/login`
    };
  }
  function h(tag, props = {}, ...children) {
    const el = document.createElement(tag);
    for (const [key, value] of Object.entries(props || {})) {
      if (value === void 0 || value === null || value === false) continue;
      if (key === "class") el.className = value;
      else if (key === "text") el.textContent = value;
      else if (key === "on") for (const [event, fn] of Object.entries(value)) el.addEventListener(event, fn);
      else if (key === "attrs") {
        for (const [name, attr] of Object.entries(value)) {
          if (attr !== false && attr !== null && attr !== void 0) el.setAttribute(name, attr === true ? "" : String(attr));
        }
      } else if (key === "innerHTML" || key === "outerHTML") throw new Error("h() never sets HTML");
      else el[key] = value;
    }
    for (const child of children.flat(Infinity)) {
      if (child === null || child === void 0 || child === false) continue;
      el.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return el;
  }
  function clear(el) {
    while (el.firstChild) el.firstChild.remove();
    return el;
  }
  function twoStepButton(label, confirmLabel, onConfirm, className = "btn danger") {
    let armed = false;
    let timer = 0;
    const button = h("button", {
      type: "button",
      class: className,
      text: label,
      on: {
        click: () => {
          if (!armed) {
            armed = true;
            button.textContent = confirmLabel;
            button.classList.add("armed");
            timer = setTimeout(() => {
              armed = false;
              button.textContent = label;
              button.classList.remove("armed");
            }, 4e3);
            return;
          }
          clearTimeout(timer);
          armed = false;
          button.textContent = label;
          button.classList.remove("armed");
          onConfirm();
        }
      }
    });
    return button;
  }
  var dateFormat = new Intl.DateTimeFormat(void 0, { month: "short", day: "numeric" });
  function shortDate(ms) {
    return dateFormat.format(new Date(ms));
  }
  function timeAgo(ms, nowMs = Date.now()) {
    const minutes = Math.max(0, Math.round((nowMs - ms) / 6e4));
    if (minutes < 1) return "just now";
    if (minutes < 60) return `${minutes} min ago`;
    const hours = Math.round(minutes / 60);
    if (hours < 24) return `${hours} h ago`;
    return shortDate(ms);
  }
  var CATEGORIES = [
    { id: "gameplay", label: "Gameplay" },
    { id: "world", label: "Planet & world" },
    { id: "blocks", label: "Blocks & mods" },
    { id: "vehicles", label: "Vehicles & weapons" },
    { id: "events", label: "Events" },
    { id: "server", label: "Server & rules" },
    { id: "other", label: "Other" }
  ];
  var CURRENT_SEASON = "4";
  var SEASONS = ["4", "3"];
  var SEASON_PATTERN = /^\d{1,2}$/;
  function sectionSeason(section) {
    return typeof section?.season === "string" && SEASON_PATTERN.test(section.season) ? section.season : CURRENT_SEASON;
  }
  var ITEM_STATUSES = ["todo", "doing", "done"];
  var ITEM_STATUS_LABEL = { todo: "To do", doing: "In progress", done: "Done" };
  var SUGGESTION_STATUSES = ["new", "review", "planned", "added", "declined"];
  var SUGGESTION_STATUS_LABEL = {
    new: "New",
    review: "Under review",
    planned: "Planned",
    added: "Added",
    declined: "Not doing"
  };
  var LIMITS = {
    textMin: 10,
    textMax: 1e3,
    gamertagMax: 32,
    replyMax: 1e3,
    noteMax: 2e3,
    itemTextMax: 200,
    publicNoteMax: 300,
    sectionTitleMax: 80,
    introMax: 600,
    titleMax: 60,
    sectionsMax: 40,
    itemsMax: 400
  };
  var CATEGORY_IDS = new Set(CATEGORIES.map((c) => c.id));
  var CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F‪-‮⁦-⁩]/g;
  var ID_PATTERN = /^[A-Za-z0-9_-]{1,40}$/;
  var fail = (error) => ({ ok: false, error });
  function cleanText(value, { multiline = false } = {}) {
    if (typeof value !== "string") return "";
    const s = value.replace(/\r\n?/g, "\n").replace(CONTROL, "");
    if (!multiline) return s.replace(/\s+/g, " ").trim();
    return s.split("\n").map((line) => line.replace(/[ \t]+$/, "")).join("\n").replace(/\n{3,}/g, "\n\n").trim();
  }
  function cleanId(value) {
    return typeof value === "string" && ID_PATTERN.test(value) ? value : "";
  }
  function validateSeason(doc) {
    if (!doc || typeof doc !== "object") return fail("The checklist is missing.");
    const title = cleanText(doc.title);
    if (!title) return fail("The season needs a title.");
    if (title.length > LIMITS.titleMax) return fail("The season title is too long (60 characters max).");
    const intro = cleanText(doc.intro ?? "", { multiline: true });
    if (intro.length > LIMITS.introMax) return fail("The intro is too long (600 characters max).");
    let launchAt = null;
    if (doc.launchAt !== null && doc.launchAt !== void 0 && doc.launchAt !== "") {
      const time = typeof doc.launchAt === "string" ? Date.parse(doc.launchAt) : NaN;
      if (!Number.isFinite(time)) return fail("The launch date isn't a real date.");
      launchAt = new Date(time).toISOString();
    }
    if (!Array.isArray(doc.sections)) return fail("The checklist has no sections.");
    if (doc.sections.length > LIMITS.sectionsMax) return fail("Too many sections (40 max).");
    const ids = new Set();
    let itemCount = 0;
    const sections = [];
    for (const section of doc.sections) {
      if (!section || typeof section !== "object") return fail("A section is broken.");
      const id = cleanId(section.id);
      if (!id) return fail("A section is missing its id.");
      if (ids.has(id)) return fail("Two parts of the list share an id.");
      ids.add(id);
      const sectionTitle = cleanText(section.title);
      if (!sectionTitle) return fail("Every section needs a title.");
      if (sectionTitle.length > LIMITS.sectionTitleMax) return fail("A section title is too long (80 characters max).");
      if (!Array.isArray(section.items)) return fail("A section is broken.");
      const items = [];
      for (const item of section.items) {
        itemCount += 1;
        if (itemCount > LIMITS.itemsMax) return fail("Too many items (400 max).");
        if (!item || typeof item !== "object") return fail("An item is broken.");
        const itemId = cleanId(item.id);
        if (!itemId) return fail("An item is missing its id.");
        if (ids.has(itemId)) return fail("Two parts of the list share an id.");
        ids.add(itemId);
        const text = cleanText(item.text);
        if (!text) return fail("Every item needs some text.");
        if (text.length > LIMITS.itemTextMax) return fail("Item text is too long (200 characters max).");
        if (!ITEM_STATUSES.includes(item.status)) return fail("An item has an unknown status.");
        const publicNote = cleanText(item.publicNote ?? "");
        if (publicNote.length > LIMITS.publicNoteMax) return fail("A public note is too long (300 characters max).");
        const note = cleanText(item.note ?? "", { multiline: true });
        if (note.length > LIMITS.noteMax) return fail("A private note is too long (2,000 characters max).");
        items.push({ id: itemId, text, status: item.status, public: item.public === true, publicNote, note });
      }
      sections.push({ id, title: sectionTitle, season: sectionSeason(section), items });
    }
    return { ok: true, value: { title, intro, launchAt, sections } };
  }
  function allItems(season) {
    return season.sections.flatMap((section) => section.items);
  }
  function seasonProgress(items) {
    const done = items.filter((i) => i.status === "done").length;
    const doing = items.filter((i) => i.status === "doing").length;
    const total = items.length;
    if (!total) return { done, doing, total, percent: 0 };
    const percent = done === total ? 100 : Math.min(99, Math.round((done + doing / 2) / total * 100));
    return { done, doing, total, percent };
  }
  function publicSeason(season, seasonNo = CURRENT_SEASON) {
    const sections = [];
    for (const section of season.sections) {
      if (sectionSeason(section) !== seasonNo) continue;
      const items = section.items.filter((item) => item.public).map((item) => ({ id: item.id, text: item.text, status: item.status, publicNote: item.publicNote }));
      if (items.length) sections.push({ id: section.id, title: section.title, items });
    }
    const current = seasonNo === CURRENT_SEASON;
    return {
      title: current ? season.title : `Season ${seasonNo}`,
      intro: current ? season.intro : `What got built in Season ${seasonNo}.`,
      launchAt: current ? season.launchAt : null,
      past: !current,
      sections,
      progress: seasonProgress(sections.flatMap((s) => s.items))
    };
  }
  function makeId(prefix) {
    const bytes = new Uint8Array(8);
    crypto.getRandomValues(bytes);
    let out = "";
    for (const b of bytes) out += (b % 36).toString(36);
    return `${prefix}-${out}`;
  }
  function countdownParts(launchAt, nowMs) {
    const time = launchAt ? Date.parse(launchAt) : NaN;
    if (!Number.isFinite(time)) return { state: "unset", days: 0, hours: 0, minutes: 0 };
    const diff = time - nowMs;
    if (diff <= 0) return { state: "live", days: 0, hours: 0, minutes: 0 };
    const totalMinutes = Math.floor(diff / 6e4);
    return {
      state: "upcoming",
      days: Math.floor(totalMinutes / 1440),
      hours: Math.floor(totalMinutes % 1440 / 60),
      minutes: totalMinutes % 60
    };
  }
  function itemIndex(season) {
    const map = new Map();
    for (const section of season.sections) {
      section.items.forEach((item, index) => map.set(item.id, { item, sectionId: section.id, index }));
    }
    return map;
  }
  var same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  var sectionHead = (s) => ({ id: s.id, title: s.title, season: sectionSeason(s) });
  function mergeSeason(base, mine, theirs) {
    const out = { title: theirs.title, intro: theirs.intro, launchAt: theirs.launchAt, sections: [] };
    for (const field of ["title", "intro", "launchAt"]) if (!same(mine[field], base[field])) out[field] = mine[field];
    const baseSections = new Map(base.sections.map((s) => [s.id, s]));
    const mineSections = new Map(mine.sections.map((s) => [s.id, s]));
    const theirSections = new Map(theirs.sections.map((s) => [s.id, s]));
    const order = [];
    for (const s of theirs.sections) {
      if (baseSections.has(s.id) && !mineSections.has(s.id)) continue;
      order.push(s.id);
    }
    mine.sections.forEach((s, i) => {
      if (order.includes(s.id) || baseSections.has(s.id)) return;
      order.splice(Math.min(i, order.length), 0, s.id);
    });
    const result = new Map(order.map((id) => {
      const m = mineSections.get(id);
      const b = baseSections.get(id);
      const t = theirSections.get(id);
      const head = m && (!b || !same(sectionHead(m), sectionHead(b))) ? m : t ?? m;
      return [id, { id, title: head.title, season: sectionSeason(head), items: [] }];
    }));
    const bi = itemIndex(base);
    const mi = itemIndex(mine);
    const ti = itemIndex(theirs);
    const place = (entry, item) => {
      const section = result.get(entry.sectionId) ?? result.get(order[order.length - 1]);
      if (section) section.items.push(item);
    };
    const placed = new Set();
    for (const s of theirs.sections) {
      for (const t of s.items) {
        const b = bi.get(t.id);
        const m = mi.get(t.id);
        if (b && !m) continue;
        const mineChanged = m && (!b || !same(m.item, b.item));
        const mineMoved = m && b && m.sectionId !== b.sectionId;
        place(mineMoved ? m : ti.get(t.id), mineChanged ? m.item : t);
        placed.add(t.id);
      }
    }
    for (const s of mine.sections) {
      for (const m of s.items) {
        if (placed.has(m.id)) continue;
        const b = bi.get(m.id);
        if (b && same(m, b.item)) continue;
        place(mi.get(m.id), m);
      }
    }
    out.sections = order.map((id) => result.get(id));
    return out;
  }
  var whenFormat = new Intl.DateTimeFormat(void 0, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  function countdownText(launchAt, title, nowMs) {
    const parts = countdownParts(launchAt, nowMs);
    if (parts.state === "unset") return { mid: "Launch date not announced yet.", small: "It goes up here and in Discord as soon as it's set." };
    if (parts.state === "live") return { mid: `${title} is live.`, small: "" };
    const { days, hours, minutes } = parts;
    let big = "under a minute";
    if (days) big = `${days}d ${hours}h ${minutes}m`;
    else if (hours) big = `${hours}h ${minutes}m`;
    else if (minutes) big = `${minutes}m`;
    return { label: "Launches in", big, small: `${whenFormat.format(new Date(launchAt))} your time` };
  }
  function fillCountdown(el, nowMs) {
    const text = countdownText(el.dataset.launch || null, el.dataset.title || "Season", nowMs);
    const parts = [
      text.label && h("span", { class: "lbl", text: text.label }),
      text.big && h("span", { class: "big", text: text.big }),
      text.mid && h("span", { class: "mid", text: text.mid }),
      text.small && h("span", { class: "muted", text: text.small })
    ];
    clear(el).append(...parts.filter(Boolean));
    return el;
  }
  function tickCountdowns(root, nowMs) {
    for (const el of root.querySelectorAll("[data-launch]")) fillCountdown(el, nowMs);
  }
  function meter(percent) {
    const fill = h("span");
    fill.style.width = `${percent}%`;
    return h("div", {
      class: "bar",
      attrs: { role: "progressbar", "aria-valuemin": 0, "aria-valuemax": 100, "aria-valuenow": percent, "aria-label": "Season progress" }
    }, fill);
  }
  function sectionCard(section) {
    return h(
      "div",
      { class: "card sec" },
      h("h3", { text: section.title }),
      h("ul", { class: "items" }, section.items.map((item) => h(
        "li",
        { class: `it st-${item.status}` },
        h("span", { class: `chip st-${item.status}`, text: ITEM_STATUS_LABEL[item.status] }),
        h("span", { class: "txt" }, item.text, item.publicNote ? h("span", { class: "pn", text: item.publicNote }) : null)
      )))
    );
  }
  function renderPast(pub) {
    const { done, total } = pub.progress;
    return h(
      "section",
      { class: "season past" },
      h(
        "div",
        { class: "s-head" },
        h("h2", { text: pub.title }),
        pub.intro ? h("p", { class: "intro", text: pub.intro }) : null
      ),
      total ? h("div", { class: "s-stats one" }, h(
        "div",
        { class: "card prog" },
        h("span", { class: "big", text: `${done} done` }),
        h("span", { class: "muted", text: done === total ? "Everything on this list shipped." : `${total - done} more didn't make it in.` })
      )) : null,
      pub.sections.length ? h("div", { class: "secs" }, pub.sections.map(sectionCard)) : h(
        "p",
        { class: "card empty", text: `The ${pub.title} recap isn't written up yet. For now, see what's coming in Season 4.` },
        " ",
        h("a", { href: "#season", text: "Go to Season 4" })
      )
    );
  }
  function renderSeasonPublic(pub, nowMs) {
    if (pub.past) return renderPast(pub);
    const count = h("div", { class: "card count", attrs: { "data-launch": pub.launchAt || "", "data-title": pub.title } });
    fillCountdown(count, nowMs);
    const { done, doing, total, percent } = pub.progress;
    const progress = h(
      "div",
      { class: "card prog" },
      h("span", { class: "big", text: `${percent}% ready` }),
      meter(percent),
      h("span", { class: "muted", text: total ? `${done} of ${total} done, ${doing} in progress` : "Nothing on the list yet." })
    );
    return h(
      "section",
      { class: "season" },
      h(
        "div",
        { class: "s-head" },
        h("h2", { text: pub.title }),
        pub.intro ? h("p", { class: "intro", text: pub.intro }) : null
      ),
      h("div", { class: "s-stats" }, count, progress),
      pub.sections.length ? h("div", { class: "secs" }, pub.sections.map(sectionCard)) : h("p", { class: "card empty", text: "Nothing to show yet. Check back soon." })
    );
  }
  var FILTERS = [["all", "All items"], ["open", "Not done"], ["public", "Public"], ["private", "Private"]];
  var pad = (n) => String(n).padStart(2, "0");
  function toLocalInput(iso) {
    const d = iso ? new Date(iso) : null;
    if (!d || Number.isNaN(d.getTime())) return "";
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  function fromLocalInput(value) {
    const d = value ? new Date(value) : null;
    return d && !Number.isNaN(d.getTime()) ? d.toISOString() : null;
  }
  var iconButton = (label, glyph, onClick, disabled) => h("button", { type: "button", class: "btn ghost icon", text: glyph, disabled, attrs: { "aria-label": label, title: label }, on: { click: onClick } });
  function createSeasonEditor({ api, initial, onMessage, onAuthLost, onSectionsChanged }) {
    let doc = structuredClone(initial.doc);
    let base = structuredClone(initial.doc);
    let version = initial.version;
    let seasonView = CURRENT_SEASON;
    let filter = "all";
    let timer = 0;
    let saving = false;
    let again = false;
    let dirty = false;
    let waiters = [];
    const openNotes = new Set();
    const el = h("section", { class: "editor" });
    const list = h("div", { class: "ed-list" });
    const stats = h("span", { class: "ed-stats" });
    const saveState = h("span", { class: "save-state ok", text: "All changes saved", attrs: { role: "status", "aria-live": "polite" } });
    const saveNow = h("button", { type: "button", class: "btn ghost", text: "Save now", hidden: true, on: { click: () => save() } });
    let filterSelect;
    function setSave(text, kind) {
      saveState.textContent = text;
      saveState.className = `save-state ${kind}`;
      saveNow.hidden = kind !== "bad";
    }
    function updateStats() {
      const overall = seasonProgress(allItems(doc));
      const shown = publicSeason(doc).progress;
      if (seasonView !== CURRENT_SEASON) {
        const past = publicSeason(doc, seasonView).progress;
        stats.textContent = `Players see ${past.total} public items on the Season ${seasonView} tab.`;
        return;
      }
      stats.textContent = `Players see ${shown.percent}% ready from ${shown.total} public items. Everything: ${overall.percent}%, ${overall.done} of ${overall.total} done.`;
    }
    function settle() {
      const done = waiters;
      waiters = [];
      for (const resolve of done) resolve();
    }
    function changed({ structure = false } = {}) {
      dirty = true;
      updateStats();
      if (structure) {
        renderList();
        onSectionsChanged?.(doc.sections);
      }
      clearTimeout(timer);
      setSave("Unsaved changes…", "pending");
      timer = setTimeout(save, 800);
    }
    async function save() {
      clearTimeout(timer);
      if (saving) {
        again = true;
        return;
      }
      const checked = validateSeason(doc);
      if (!checked.ok) {
        setSave(`Not saved yet: ${checked.error}`, "bad");
        settle();
        return;
      }
      saving = true;
      setSave("Saving…", "pending");
      const sent = structuredClone(doc);
      try {
        const result = await api.saveSeason(doc, version);
        version = result.version;
        base = sent;
        if (!again) {
          dirty = false;
          setSave("All changes saved", "ok");
        }
      } catch (err) {
        again = false;
        if (err.status === 409 && err.data?.current) {
          const theirs = err.data.current.doc;
          const merged = mergeSeason(base, doc, theirs);
          base = structuredClone(theirs);
          version = err.data.current.version;
          if (validateSeason(merged).ok) {
            doc = merged;
            again = true;
            onMessage("The list changed somewhere else at the same time (another staff member or a list key). Both sets of changes were kept.", "warn");
          } else {
            doc = structuredClone(theirs);
            dirty = false;
            onMessage("Someone else changed the list, so it was reloaded.", "warn");
            setSave("Reloaded the latest copy", "warn");
          }
          render2();
          onSectionsChanged?.(doc.sections);
        } else if (err.status === 401 || err.status === 403) {
          onAuthLost(err);
        } else {
          setSave(err.status === 400 ? `Not saved: ${err.message}` : "Couldn't save. Check your connection, then press Save now.", "bad");
        }
      } finally {
        saving = false;
        if (again) {
          again = false;
          save();
        } else {
          settle();
        }
      }
    }
    function focusLater(selector, selectText) {
      requestAnimationFrame(() => {
        const target = el.querySelector(selector);
        if (!target) return;
        target.focus();
        if (selectText) target.select?.();
      });
    }
    function visible(item) {
      if (filter === "open") return item.status !== "done";
      if (filter === "public") return item.public;
      if (filter === "private") return !item.public;
      return true;
    }
    function header() {
      const title = h("input", { id: "ed-title", value: doc.title, maxLength: LIMITS.titleMax, on: { input: (e) => {
        doc.title = e.target.value;
        changed();
      } } });
      const launch = h("input", {
        id: "ed-launch",
        type: "datetime-local",
        value: toLocalInput(doc.launchAt),
        on: { change: (e) => {
          doc.launchAt = fromLocalInput(e.target.value);
          changed();
        } }
      });
      const clearDate = h("button", { type: "button", class: "btn ghost", text: "Clear", on: { click: () => {
        launch.value = "";
        doc.launchAt = null;
        changed();
      } } });
      const intro = h("textarea", { id: "ed-intro", value: doc.intro, maxLength: LIMITS.introMax, rows: 3, on: { input: (e) => {
        doc.intro = e.target.value;
        changed();
      } } });
      filterSelect = h(
        "select",
        { id: "ed-filter", on: { change: (e) => {
          filter = e.target.value;
          renderList();
        } } },
        FILTERS.map(([value, label]) => h("option", { value, text: label, selected: value === filter }))
      );
      const addSection = h("button", {
        type: "button",
        class: "btn alt",
        text: "Add section",
        on: {
          click: () => {
            const section = { id: makeId("s"), title: "New section", season: seasonView, items: [] };
            doc.sections.push(section);
            changed({ structure: true });
            focusLater(`[data-sec="${section.id}"] .sec-title`, true);
          }
        }
      });
      const past = seasonView !== CURRENT_SEASON;
      return h(
        "div",
        { class: "card ed-head" },
        h("h2", { text: past ? `Season ${seasonView} recap` : "Season checklist" }),
        h("p", { class: "muted", text: past ? `Sections here show on the Season ${seasonView} tab. Only items marked Public show to players. The name, date and intro below are for Season ${CURRENT_SEASON}.` : "Changes save by themselves. Only items marked Public show on the player page." }),
        h(
          "div",
          { class: "ed-fields" },
          h("div", {}, h("label", { htmlFor: "ed-title", text: "Season name" }), title),
          h("div", {}, h("label", { htmlFor: "ed-launch", text: "Launch date and time (your time)" }), h("div", { class: "row" }, launch, clearDate)),
          h("div", { class: "wide" }, h("label", { htmlFor: "ed-intro", text: "Intro players see" }), intro)
        ),
        h("div", { class: "ed-bar" }, saveState, saveNow, stats),
        h("div", { class: "row ed-tools" }, h("label", { htmlFor: "ed-filter", text: "Show" }), filterSelect, addSection)
      );
    }
    function itemRow(section, item) {
      const index = () => section.items.indexOf(item);
      const rowClass = () => `eit st-${item.status}${item.public ? " is-public" : ""}`;
      const status = h("select", {
        class: "st",
        attrs: { "aria-label": "Status" },
        on: { change: (e) => {
          item.status = e.target.value;
          row.className = rowClass();
          changed();
        } }
      }, ITEM_STATUSES.map((s) => h("option", { value: s, text: ITEM_STATUS_LABEL[s], selected: s === item.status })));
      const text = h("textarea", {
        class: "txt",
        value: item.text,
        maxLength: LIMITS.itemTextMax,
        rows: item.text.length > 70 ? 2 : 1,
        attrs: { "aria-label": "Checklist item" },
        on: {
          input: (e) => {
            item.text = e.target.value.replace(/\n/g, " ");
            e.target.style.height = "auto";
            e.target.style.height = `${e.target.scrollHeight + 2}px`;
            changed();
          },
          keydown: (e) => {
            if (e.key === "Enter") e.preventDefault();
          }
        }
      });
      const publicBox = h("input", {
        type: "checkbox",
        checked: item.public,
        on: { change: (e) => {
          item.public = e.target.checked;
          row.className = rowClass();
          changed();
        } }
      });
      const publicNote = h("input", {
        id: `pn-${item.id}`,
        value: item.publicNote,
        maxLength: LIMITS.publicNoteMax,
        on: { input: (e) => {
          item.publicNote = e.target.value;
          changed();
        } }
      });
      const note = h("textarea", {
        id: `nt-${item.id}`,
        value: item.note,
        maxLength: LIMITS.noteMax,
        rows: 2,
        on: { input: (e) => {
          item.note = e.target.value;
          changed();
        } }
      });
      const moveTo = h("select", {
        id: `mv-${item.id}`,
        on: {
          change: (e) => {
            const target = doc.sections.find((s) => s.id === e.target.value);
            if (!target || target === section) return;
            section.items.splice(index(), 1);
            target.items.push(item);
            changed({ structure: true });
          }
        }
      }, doc.sections.filter((s) => sectionSeason(s) === sectionSeason(section)).map((s) => h("option", { value: s.id, text: s.title || "Untitled section", selected: s === section })));
      const shift = (delta) => {
        const i = index();
        const j = i + delta;
        if (j < 0 || j >= section.items.length) return;
        [section.items[i], section.items[j]] = [section.items[j], section.items[i]];
        changed({ structure: true });
      };
      const remove = twoStepButton("Delete item", "Really delete?", () => {
        section.items.splice(index(), 1);
        openNotes.delete(item.id);
        changed({ structure: true });
      }, "btn ghost danger");
      const more = h(
        "details",
        { class: "eit-more", open: openNotes.has(item.id) },
        h("summary", { text: item.publicNote || item.note ? "Notes, order and delete (has notes)" : "Notes, order and delete" }),
        h("label", { htmlFor: publicNote.id, text: "Note players see" }),
        publicNote,
        h("label", { htmlFor: note.id, text: "Private note" }),
        note,
        h(
          "div",
          { class: "row" },
          iconButton("Move item up", "↑", () => shift(-1), index() === 0),
          iconButton("Move item down", "↓", () => shift(1), index() === section.items.length - 1),
          h("label", { htmlFor: moveTo.id, text: "Section" }),
          moveTo,
          remove
        )
      );
      more.addEventListener("toggle", () => {
        if (more.open) openNotes.add(item.id);
        else openNotes.delete(item.id);
      });
      const row = h(
        "li",
        { class: rowClass(), attrs: { "data-item": item.id } },
        h("div", { class: "eit-main" }, status, text, h("label", { class: "pub" }, publicBox, "Public")),
        more
      );
      return row;
    }
    function sectionCard2(section, si) {
      const shown = section.items.filter(visible);
      const title = h("input", {
        class: "sec-title",
        value: section.title,
        maxLength: LIMITS.sectionTitleMax,
        attrs: { "aria-label": "Section title" },
        on: { input: (e) => {
          section.title = e.target.value;
          changed();
          onSectionsChanged?.(doc.sections);
        } }
      });
      const mySeason = sectionSeason(section);
      const neighbour = (delta) => {
        for (let j = si + delta; j >= 0 && j < doc.sections.length; j += delta) {
          if (sectionSeason(doc.sections[j]) === mySeason) return j;
        }
        return -1;
      };
      const move = (delta) => {
        const j = neighbour(delta);
        if (j < 0) return;
        [doc.sections[si], doc.sections[j]] = [doc.sections[j], doc.sections[si]];
        changed({ structure: true });
      };
      const seasons = [...new Set([...SEASONS, mySeason])];
      const seasonPick = h("select", {
        id: `ss-${section.id}`,
        attrs: { "aria-label": "Which season this section belongs to" },
        on: {
          change: (e) => {
            section.season = e.target.value;
            changed({ structure: true });
            onMessage(`Moved "${section.title}" to the Season ${e.target.value} tab.`, "ok");
          }
        }
      }, seasons.map((n) => h("option", { value: n, text: `Season ${n}`, selected: n === mySeason })));
      const count = section.items.length;
      const remove = twoStepButton("Delete section", count ? `Delete it and its ${count} items?` : "Really delete?", () => {
        doc.sections.splice(si, 1);
        changed({ structure: true });
      }, "btn ghost danger");
      const add = h("button", {
        type: "button",
        class: "btn ghost add-item",
        text: "Add item",
        on: {
          click: () => {
            const item = { id: makeId("i"), text: "New item", status: "todo", public: false, publicNote: "", note: "" };
            section.items.push(item);
            if (!visible(item)) {
              filter = "all";
              filterSelect.value = "all";
            }
            changed({ structure: true });
            focusLater(`[data-item="${item.id}"] .txt`, true);
          }
        }
      });
      return h(
        "div",
        { class: "card esec", attrs: { "data-sec": section.id } },
        h(
          "div",
          { class: "esec-head" },
          title,
          h(
            "div",
            { class: "row" },
            seasonPick,
            iconButton("Move section up", "↑", () => move(-1), neighbour(-1) < 0),
            iconButton("Move section down", "↓", () => move(1), neighbour(1) < 0),
            remove
          )
        ),
        shown.length ? h("ul", { class: "eitems" }, shown.map((item) => itemRow(section, item))) : null,
        shown.length < count ? h("p", { class: "muted small", text: `${count - shown.length} more hidden by the Show filter.` }) : null,
        !count ? h("p", { class: "muted small", text: "No items yet." }) : null,
        add
      );
    }
    function renderList() {
      clear(list);
      let shown = 0;
      doc.sections.forEach((section, si) => {
        if (sectionSeason(section) !== seasonView) return;
        shown += 1;
        list.append(sectionCard2(section, si));
      });
      if (!shown) {
        list.append(h("p", { class: "card empty", text: seasonView === CURRENT_SEASON ? "No sections yet. Use Add section above." : `Nothing on the Season ${seasonView} tab yet. Use Add section above, or move a finished section here with its Season picker.` }));
      }
    }
    function render2() {
      clear(el).append(header(), list);
      renderList();
      updateStats();
    }
    render2();
    return {
      el,
      get dirty() {
        return dirty || saving;
      },
      get sections() {
        return doc.sections;
      },
      showSeason(value) {
        if (seasonView === value) return;
        seasonView = value;
        render2();
      },
      replace(season) {
        clearTimeout(timer);
        doc = structuredClone(season.doc);
        base = structuredClone(season.doc);
        version = season.version;
        dirty = false;
        render2();
        setSave("All changes saved", "ok");
      },
      flushNow() {
        if (!dirty && !saving) return Promise.resolve();
        return new Promise((resolve) => {
          waiters.push(resolve);
          if (!saving) save();
        });
      }
    };
  }
  var FILTERS2 = [["all", "All"], ["review", "Under review"], ["planned", "Planned"], ["added", "Added"], ["declined", "Not doing"]];
  var TAG_KEY = "gwHubGamertag";
  var categoryLabel = (id) => CATEGORIES.find((c) => c.id === id)?.label ?? "Other";
  function remembered() {
    try {
      return localStorage.getItem(TAG_KEY) || "";
    } catch {
      return "";
    }
  }
  function remember(tag) {
    try {
      localStorage.setItem(TAG_KEY, tag);
    } catch {
      return;
    }
  }
  function suggestionForm(api) {
    const category = h(
      "select",
      { id: "sg-cat" },
      h("option", { value: "", text: "Pick one" }),
      CATEGORIES.map((c) => h("option", { value: c.id, text: c.label }))
    );
    const text = h("textarea", { id: "sg-text", maxLength: LIMITS.textMax, rows: 5, placeholder: "What should change, and why?" });
    const counter = h("span", { class: "counter", text: `0 / ${LIMITS.textMax}` });
    const tag = h("input", { id: "sg-tag", maxLength: LIMITS.gamertagMax, autocomplete: "nickname", value: remembered(), attrs: { autocapitalize: "off", spellcheck: "false" } });
    const trap = h("input", { id: "sg-web", name: "website", tabIndex: -1, autocomplete: "off" });
    const msg = h("p", { class: "msg", attrs: { role: "status", "aria-live": "polite" } });
    const send = h("button", { class: "btn", type: "submit", text: "Send idea" });
    const count = () => {
      counter.textContent = `${text.value.length} / ${LIMITS.textMax}`;
    };
    text.addEventListener("input", count);
    async function submit(event) {
      event.preventDefault();
      msg.className = "msg";
      msg.textContent = "";
      send.disabled = true;
      send.textContent = "Sending…";
      try {
        await api.submitSuggestion({ category: category.value, text: text.value, gamertag: tag.value, website: trap.value });
        remember(tag.value.trim());
        text.value = "";
        count();
        msg.classList.add("ok");
        msg.textContent = "Thanks, it's in. Staff read every one, and approved ideas show up below.";
      } catch (err) {
        msg.classList.add("bad");
        msg.textContent = err.status === 0 ? "Sending is offline right now. Try again in a minute." : err.message;
      } finally {
        send.disabled = false;
        send.textContent = "Send idea";
      }
    }
    return h(
      "form",
      { class: "card sg-form", noValidate: true, on: { submit } },
      h("h2", { text: "Got an idea for the server?" }),
      h("p", { class: "muted", text: "Staff read every one. The good ones end up on the Season 4 list." }),
      h("label", { htmlFor: "sg-cat", text: "Category" }),
      category,
      h("label", { htmlFor: "sg-text", text: "Your idea" }),
      text,
      counter,
      h("label", { htmlFor: "sg-tag", text: "Gamertag (optional)" }),
      tag,
      h("div", { class: "trap", attrs: { "aria-hidden": "true" } }, h("label", { htmlFor: "sg-web", text: "Leave this empty" }), trap),
      h("div", { class: "row" }, send),
      msg
    );
  }
  function publicCard(s) {
    return h(
      "li",
      { class: "card sg" },
      h(
        "div",
        { class: "sg-top" },
        h("span", { class: `chip st-${s.status}`, text: SUGGESTION_STATUS_LABEL[s.status] }),
        h("span", { text: categoryLabel(s.category) }),
        h("time", { dateTime: new Date(s.createdAt).toISOString(), text: shortDate(s.createdAt) })
      ),
      h("p", { class: "sg-text", text: s.text }),
      s.gamertag ? h("p", { class: "by" }, "Sent by ", h("b", { text: s.gamertag })) : null,
      s.reply ? h("div", { class: "reply" }, h("span", { class: "rl", text: "Staff" }), h("p", { text: s.reply })) : null
    );
  }
  function board(list, offline, onRetry) {
    const wrap = h("div", { class: "board" }, h("h2", { text: "Ideas on the board" }));
    if (offline) {
      wrap.append(h(
        "div",
        { class: "card empty bad" },
        h("p", { text: "Can't reach the server list right now. Try again in a minute." }),
        h("button", { type: "button", class: "btn ghost", text: "Try again", on: { click: onRetry } })
      ));
      return wrap;
    }
    let filter = "all";
    const filters = h("div", { class: "filters", attrs: { role: "group", "aria-label": "Filter ideas" } });
    const cards = h("ul", { class: "cards" });
    function draw() {
      clear(filters);
      clear(cards);
      for (const [id, label] of FILTERS2) {
        const n = id === "all" ? list.length : list.filter((s) => s.status === id).length;
        if (id !== "all" && !n) continue;
        filters.append(h("button", {
          type: "button",
          class: `pill${filter === id ? " on" : ""}`,
          attrs: { "aria-pressed": filter === id ? "true" : "false" },
          on: { click: () => {
            filter = id;
            draw();
          } }
        }, label, h("b", { text: String(n) })));
      }
      const shown = filter === "all" ? list : list.filter((s) => s.status === filter);
      if (!shown.length) cards.append(h("li", { class: "card empty", text: "No ideas on the board yet. Be the first." }));
      for (const s of shown) cards.append(publicCard(s));
    }
    draw();
    wrap.append(filters, cards);
    return wrap;
  }
  function renderSuggestionsPublic({ suggestions, api, offline = false, onRetry }) {
    return h(
      "section",
      { class: "sugg" },
      h("div", { class: "grid2" }, suggestionForm(api), board(suggestions || [], offline, onRetry))
    );
  }
  var FILTERS3 = [
    ["new", "New", (s) => s.status === "new"],
    ["board", "On the board", (s) => s.isPublic],
    ["hidden", "Hidden", (s) => !s.isPublic],
    ["all", "All", () => true]
  ];
  function createSuggestionsDesk({ api, suggestions, sections, beforeChecklist, onSeason, onMessage, onAuthLost }) {
    let list = suggestions.slice();
    let sectionList = sections;
    let filter = list.some((s) => s.status === "new") ? "new" : "all";
    const el = h("section", { class: "desk" });
    const filters = h("div", { class: "filters", attrs: { role: "group", "aria-label": "Filter suggestions" } });
    const cards = h("ul", { class: "cards" });
    const fail4 = (err) => {
      if (err.status === 401 || err.status === 403) onAuthLost(err);
      else onMessage(err.message, "bad");
    };
    function targetOptions(select) {
      const keep = select.value;
      clear(select).append(
        h("option", { value: "", text: "From suggestions" }),
        ...sectionList.filter((s) => s.id !== "from-suggestions").map((s) => h("option", { value: s.id, text: s.title || "Untitled section" }))
      );
      select.value = [...select.options].some((o) => o.value === keep) ? keep : "";
    }
    function drawFilters() {
      clear(filters);
      for (const [id, label, test] of FILTERS3) {
        filters.append(h("button", {
          type: "button",
          class: `pill${filter === id ? " on" : ""}`,
          attrs: { "aria-pressed": filter === id ? "true" : "false" },
          on: { click: () => {
            filter = id;
            draw();
          } }
        }, label, h("b", { text: String(list.filter(test).length) })));
      }
    }
    function swap(updated) {
      list = list.map((s) => s.id === updated.id ? updated : s);
      const old = cards.querySelector(`[data-id="${updated.id}"]`);
      if (old) {
        const fresh = card(updated);
        for (const name of ["reply", "note"]) {
          const before = old.querySelector(`textarea[data-field="${name}"]`);
          const after = fresh.querySelector(`textarea[data-field="${name}"]`);
          if (before && after && before.dataset.dirty === "1") {
            after.value = before.value;
            after.dataset.dirty = "1";
          }
        }
        old.replaceWith(fresh);
      }
      drawFilters();
    }
    function card(s) {
      const patch = async (change, done) => {
        try {
          const { suggestion } = await api.patchSuggestion(s.id, change);
          swap(suggestion);
          if (done) onMessage(done(suggestion), "ok");
        } catch (err) {
          fail4(err);
          swap(list.find((x) => x.id === s.id) || s);
        }
      };
      const status = h("select", {
        id: `ss-${s.id}`,
        on: { change: (e) => patch({ status: e.target.value }) }
      }, SUGGESTION_STATUSES.map((value) => h("option", { value, text: SUGGESTION_STATUS_LABEL[value], selected: value === s.status })));
      const toggle = h("button", {
        type: "button",
        class: s.isPublic ? "btn ghost" : "btn",
        text: s.isPublic ? "Hide from board" : "Show on board",
        on: {
          click: () => {
            toggle.disabled = true;
            patch({ isPublic: !s.isPublic }, (x) => x.isPublic ? "It's on the public board now." : "Hidden from the public board.");
          }
        }
      });
      const field = (name, value, max) => {
        const area = h("textarea", { id: `${name}-${s.id}`, value, maxLength: max, rows: 2, attrs: { "data-field": name } });
        area.addEventListener("input", () => {
          area.dataset.dirty = "1";
        });
        return area;
      };
      const reply = field("reply", s.reply, LIMITS.replyMax);
      const note = field("note", s.note, LIMITS.noteMax);
      const saved = h("span", { class: "muted small", attrs: { role: "status", "aria-live": "polite" } });
      const saveText = h("button", {
        type: "button",
        class: "btn alt",
        text: "Save reply and note",
        on: {
          click: async () => {
            saveText.disabled = true;
            try {
              const { suggestion } = await api.patchSuggestion(s.id, { reply: reply.value, note: note.value });
              list = list.map((x) => x.id === s.id ? suggestion : x);
              Object.assign(s, suggestion);
              reply.dataset.dirty = "";
              note.dataset.dirty = "";
              saved.textContent = suggestion.isPublic && suggestion.reply ? "Saved. Players can see the reply." : "Saved.";
            } catch (err) {
              fail4(err);
            } finally {
              saveText.disabled = false;
            }
          }
        }
      });
      const target = h("select", { id: `to-${s.id}`, attrs: { "data-target": "1" } });
      targetOptions(target);
      const add = h("button", {
        type: "button",
        class: "btn ghost",
        text: "Add to checklist",
        on: {
          click: async () => {
            add.disabled = true;
            try {
              await beforeChecklist?.();
              const result = await api.suggestionToChecklist(s.id, target.value || void 0);
              onSeason(result.season);
              swap(result.suggestion);
              onMessage("Added to the Season 4 checklist as a private item.", "ok");
            } catch (err) {
              fail4(err);
              add.disabled = false;
            }
          }
        }
      });
      const remove = twoStepButton("Delete", "Really delete?", async () => {
        try {
          await api.deleteSuggestion(s.id);
          list = list.filter((x) => x.id !== s.id);
          draw();
          onMessage("Suggestion deleted.", "ok");
        } catch (err) {
          fail4(err);
        }
      }, "btn ghost danger");
      return h(
        "li",
        { class: `card dsg${s.isPublic ? " is-public" : ""}`, attrs: { "data-id": s.id } },
        h(
          "div",
          { class: "sg-top" },
          h("span", { class: `chip st-${s.status}`, text: SUGGESTION_STATUS_LABEL[s.status] }),
          h("span", { text: categoryLabel(s.category) }),
          s.gamertag ? h("b", { text: s.gamertag }) : h("span", { text: "No gamertag" }),
          h("time", { dateTime: new Date(s.createdAt).toISOString(), text: timeAgo(s.createdAt) }),
          h("span", { class: s.isPublic ? "flag" : "flag off", text: s.isPublic ? "On the board" : "Hidden" })
        ),
        h("p", { class: "sg-text", text: s.text }),
        h("div", { class: "row dsg-ctl" }, h("label", { htmlFor: status.id, text: "Status" }), status, toggle),
        h(
          "div",
          { class: "dsg-notes" },
          h("div", {}, h("label", { htmlFor: reply.id, text: "Reply players see" }), reply),
          h("div", {}, h("label", { htmlFor: note.id, text: "Private note" }), note)
        ),
        h("div", { class: "row" }, saveText, saved),
        h("div", { class: "row dsg-foot" }, h("label", { htmlFor: target.id, text: "Add to checklist in" }), target, add, remove)
      );
    }
    function draw() {
      drawFilters();
      clear(cards);
      const test = FILTERS3.find(([id]) => id === filter)[2];
      const shown = list.filter(test);
      if (!shown.length) {
        cards.append(h("li", { class: "card empty", text: filter === "new" ? "No new suggestions. All caught up." : "Nothing here." }));
      }
      for (const s of shown) cards.append(card(s));
    }
    el.append(h("div", { class: "desk-head" }, h("h2", { text: "Suggestions" }), filters), cards);
    draw();
    return {
      el,
      setSections(next) {
        sectionList = next;
        for (const select of cards.querySelectorAll("select[data-target]")) targetOptions(select);
      }
    };
  }
  var DONATION_LIMITS = { introMax: 600, linksMax: 12, labelMax: 60, urlMax: 500, noteMax: 200 };
  var fail2 = (error) => ({ ok: false, error });
  function cleanUrl(value) {
    const text = typeof value === "string" ? value.trim() : "";
    if (!text || text.length > DONATION_LIMITS.urlMax) return "";
    let url;
    try {
      url = new URL(text);
    } catch {
      return "";
    }
    if (url.protocol !== "https:" || url.username || url.password) return "";
    return url.toString();
  }
  function validateDonations(doc) {
    if (!doc || typeof doc !== "object") return fail2("The donations page is missing.");
    const intro = cleanText(doc.intro ?? "", { multiline: true });
    if (intro.length > DONATION_LIMITS.introMax) return fail2("The donations intro is too long (600 characters max).");
    if (!Array.isArray(doc.links)) return fail2("The donation links are broken.");
    if (doc.links.length > DONATION_LIMITS.linksMax) return fail2("Too many donation links (12 max).");
    const links = [];
    for (const link of doc.links) {
      if (!link || typeof link !== "object") return fail2("A donation link is broken.");
      const label = cleanText(link.label);
      if (!label) return fail2("Every donation link needs a name, like PayPal or Ko-fi.");
      if (label.length > DONATION_LIMITS.labelMax) return fail2("A donation link name is too long (60 characters max).");
      const url = cleanUrl(link.url);
      if (!url) return fail2(`The link for ${label} must be a full https:// address.`);
      const note = cleanText(link.note ?? "");
      if (note.length > DONATION_LIMITS.noteMax) return fail2("A donation note is too long (200 characters max).");
      links.push({ label, url, note });
    }
    return { ok: true, value: { intro, links } };
  }
  function renderDonationsPublic(donations, { offline = false, onRetry } = {}) {
    const el = h("section", { class: "donate" });
    el.append(h("h2", { text: "Support the server" }));
    if (offline || !donations) {
      el.append(h(
        "div",
        { class: "card empty bad" },
        h("p", { text: "Can't reach the server right now. Try again in a minute." }),
        onRetry ? h("button", { type: "button", class: "btn ghost", text: "Try again", on: { click: onRetry } }) : null
      ));
      return el;
    }
    if (donations.intro) el.append(h("p", { class: "intro", text: donations.intro }));
    if (!donations.links.length) {
      el.append(h("p", { class: "card empty", text: "Donation links are coming soon." }));
      return el;
    }
    el.append(h("ul", { class: "don-list" }, donations.links.map((link) => h(
      "li",
      { class: "card don" },
      h("a", { class: "btn", href: link.url, target: "_blank", rel: "noopener noreferrer", text: `${link.label} ↗` }),
      link.note ? h("p", { class: "muted", text: link.note }) : null
    ))));
    return el;
  }
  function createDonationsEditor({ api, initial, onMessage, onAuthLost }) {
    let doc = structuredClone(initial);
    let dirty = false;
    const el = h("section", { class: "editor donate-ed" });
    const rows = h("div", { class: "don-rows" });
    const saveState = h("span", { class: "save-state ok", text: "Saved", attrs: { role: "status", "aria-live": "polite" } });
    const touch = () => {
      dirty = true;
      saveState.textContent = "Not saved yet";
      saveState.className = "save-state pending";
    };
    const intro = h("textarea", { id: "don-intro", value: doc.intro, maxLength: DONATION_LIMITS.introMax, rows: 3, on: { input: (e) => {
      doc.intro = e.target.value;
      touch();
    } } });
    function row(link, i) {
      const field = (key, label, max, type = "text") => {
        const id = `don-${key}-${i}`;
        return h(
          "div",
          {},
          h("label", { htmlFor: id, text: label }),
          h("input", { id, type, value: link[key] || "", maxLength: max, on: { input: (e) => {
            link[key] = e.target.value;
            touch();
          } } })
        );
      };
      const remove = twoStepButton("Remove", "Really remove?", () => {
        doc.links.splice(i, 1);
        touch();
        draw();
      }, "btn ghost danger");
      return h(
        "div",
        { class: "card don-row" },
        field("label", "Name (e.g. PayPal, Ko-fi, Cash App)", DONATION_LIMITS.labelMax),
        field("url", "Link (https://…)", DONATION_LIMITS.urlMax, "url"),
        field("note", "Short note (optional)", DONATION_LIMITS.noteMax),
        h("div", { class: "row" }, remove)
      );
    }
    function draw() {
      clear(rows);
      if (!doc.links.length) rows.append(h("p", { class: "muted", text: 'No links yet. Players see "Donation links are coming soon."' }));
      doc.links.forEach((link, i) => rows.append(row(link, i)));
    }
    const add = h("button", {
      type: "button",
      class: "btn alt",
      text: "Add a link",
      on: {
        click: () => {
          if (doc.links.length >= DONATION_LIMITS.linksMax) return onMessage("That's 12 links already.", "warn");
          doc.links.push({ label: "", url: "", note: "" });
          touch();
          draw();
          requestAnimationFrame(() => document.getElementById(`don-label-${doc.links.length - 1}`)?.focus());
        }
      }
    });
    const save = h("button", {
      type: "button",
      class: "btn",
      text: "Save donations page",
      on: {
        click: async () => {
          const checked = validateDonations(doc);
          if (!checked.ok) {
            saveState.textContent = `Not saved: ${checked.error}`;
            saveState.className = "save-state bad";
            return;
          }
          save.disabled = true;
          try {
            const result = await api.saveDonations(checked.value);
            doc = structuredClone(result.donations);
            dirty = false;
            saveState.textContent = "Saved. Players see it now.";
            saveState.className = "save-state ok";
            draw();
          } catch (err) {
            if (err.status === 401 || err.status === 403) onAuthLost(err);
            else {
              saveState.textContent = `Not saved: ${err.message}`;
              saveState.className = "save-state bad";
            }
          } finally {
            save.disabled = false;
          }
        }
      }
    });
    el.append(
      h(
        "div",
        { class: "card" },
        h("h2", { text: "Donations page" }),
        h("p", { class: "muted", text: "Everyone can see this tab. Links must start with https://." }),
        h("label", { htmlFor: intro.id, text: "Intro players see" }),
        intro
      ),
      rows,
      h("div", { class: "row" }, add, save, saveState)
    );
    draw();
    return {
      el,
      get dirty() {
        return dirty;
      }
    };
  }
  var DUMP_LIMITS = { titleMax: 120, bodyMax: 2e5, tagsMax: 8, tagMax: 30, toMax: 60, keep: 500 };
  var fail3 = (error) => ({ ok: false, error });
  function cleanTags(value) {
    const raw = Array.isArray(value) ? value : String(value ?? "").split(",");
    const tags = [];
    for (const entry of raw) {
      const tag = String(entry ?? "").trim().toLowerCase().replace(/\s+/g, "-").replace(/[^a-z0-9_-]/g, "");
      if (tag && tag.length <= DUMP_LIMITS.tagMax && !tags.includes(tag)) tags.push(tag);
      if (tags.length === DUMP_LIMITS.tagsMax) break;
    }
    return tags;
  }
  function validateDump(input) {
    if (!input || typeof input !== "object") return fail3("Send a JSON object with title and body.");
    const title = cleanText(input.title);
    if (!title) return fail3("A dump needs a title.");
    if (title.length > DUMP_LIMITS.titleMax) return fail3("The title is too long (120 characters max).");
    const body = typeof input.body === "string" ? input.body.replace(/\r\n?/g, "\n").replace(/\u0000/g, "") : "";
    if (!body.trim()) return fail3("The body is empty.");
    if (body.length > DUMP_LIMITS.bodyMax) return fail3("The body is too big (200,000 characters max). Split it into parts.");
    const to = cleanText(input.to ?? "").slice(0, DUMP_LIMITS.toMax);
    return { ok: true, value: { title, body, tags: cleanTags(input.tags), to } };
  }
  var sizeText = (n) => n >= 1e4 ? `${Math.round(n / 1e3)}k characters` : `${n.toLocaleString()} characters`;
  function createDumpsDesk({ api, onMessage, onAuthLost }) {
    let dumps = [];
    let tag = "";
    let openId = null;
    const bodies = new Map();
    const el = h("section", { class: "desk dumps" });
    const list = h("ul", { class: "cards dump-list" });
    const tagBar = h("div", { class: "filters", attrs: { role: "group", "aria-label": "Filter by tag" } });
    const fail4 = (err) => {
      if (err.status === 401 || err.status === 403) onAuthLost(err);
      else onMessage(err.message, "bad");
    };
    async function copy(text, button, label) {
      try {
        await navigator.clipboard.writeText(text);
        button.textContent = "Copied";
        setTimeout(() => {
          button.textContent = label;
        }, 2500);
      } catch {
        onMessage("Couldn't copy. Select the text and copy it by hand.", "warn");
      }
    }
    const title = h("input", { id: "dump-title", maxLength: DUMP_LIMITS.titleMax, placeholder: "What this is, e.g. Planet texture list", autocomplete: "off" });
    const tags = h("input", { id: "dump-tags", placeholder: "s4, planet", autocomplete: "off" });
    const to = h("input", { id: "dump-to", maxLength: DUMP_LIMITS.toMax, placeholder: "Optional, e.g. trade chat", autocomplete: "off" });
    const body = h("textarea", { id: "dump-body", rows: 8, maxLength: DUMP_LIMITS.bodyMax, attrs: { spellcheck: "false" } });
    const post = h("button", {
      type: "button",
      class: "btn",
      text: "Post dump",
      on: {
        click: async () => {
          const checked = validateDump({ title: title.value, body: body.value, tags: tags.value, to: to.value });
          if (!checked.ok) return onMessage(checked.error, "warn");
          post.disabled = true;
          try {
            const { dump } = await api.postDump(checked.value);
            dumps = [dump, ...dumps.filter((d) => d.id !== dump.id)];
            bodies.set(dump.id, checked.value.body);
            title.value = "";
            body.value = "";
            to.value = "";
            onMessage(`Posted "${dump.title}".`, "ok");
            draw();
          } catch (err) {
            fail4(err);
          } finally {
            post.disabled = false;
          }
        }
      }
    });
    function drawTags() {
      const all = [...new Set(dumps.flatMap((d) => d.tags))].sort();
      clear(tagBar);
      if (!all.length) return;
      for (const [value, label] of [["", "All"], ...all.map((t) => [t, `#${t}`])]) {
        tagBar.append(h("button", {
          type: "button",
          class: `pill${tag === value ? " on" : ""}`,
          text: label,
          attrs: { "aria-pressed": tag === value ? "true" : "false" },
          on: { click: () => {
            tag = value;
            draw();
          } }
        }));
      }
    }
    async function open(dump) {
      if (openId === dump.id) {
        openId = null;
        draw();
        return;
      }
      openId = dump.id;
      draw();
      if (bodies.has(dump.id)) return;
      try {
        const full = (await api.getDump(dump.id)).dump;
        bodies.set(dump.id, full.body);
      } catch (err) {
        openId = null;
        fail4(err);
      }
      draw();
    }
    function card(dump) {
      const isOpen = openId === dump.id;
      const text = bodies.get(dump.id);
      const meta = [`From ${dump.author}`, dump.to ? `for ${dump.to}` : "", timeAgo(dump.createdAt), sizeText(dump.size)].filter(Boolean).join(" · ");
      const remove = twoStepButton("Delete", "Really delete?", async () => {
        try {
          await api.deleteDump(dump.id);
          dumps = dumps.filter((d) => d.id !== dump.id);
          bodies.delete(dump.id);
          draw();
        } catch (err) {
          fail4(err);
        }
      }, "btn ghost danger");
      const toggle = h("button", { type: "button", class: "btn alt", text: isOpen ? "Hide" : "Read", attrs: { "aria-expanded": String(isOpen) }, on: { click: () => open(dump) } });
      const copyButton = h("button", { type: "button", class: "btn ghost", text: "Copy", disabled: !text, on: { click: (e) => copy(text, e.target, "Copy") } });
      return h(
        "li",
        { class: "card dump", attrs: { "data-id": dump.id } },
        h(
          "div",
          { class: "sg-top" },
          h("b", { text: dump.title }),
          ...dump.tags.map((t) => h("span", { class: "chip tag", text: `#${t}` }))
        ),
        h("p", { class: "muted small", text: meta }),
        isOpen ? h("pre", { class: "dump-body", text: text ?? "Loading…", attrs: { tabindex: "0" } }) : null,
        h("div", { class: "row" }, toggle, isOpen ? copyButton : null, remove)
      );
    }
    function draw() {
      drawTags();
      clear(list);
      const shown = tag ? dumps.filter((d) => d.tags.includes(tag)) : dumps;
      if (!shown.length) list.append(h("li", { class: "card empty", text: dumps.length ? "No dumps with that tag." : "Nothing here yet. Claude chats with a list key post here; you can post too." }));
      for (const dump of shown) list.append(card(dump));
    }
    el.append(
      h("div", { class: "desk-head" }, h("h2", { text: "Claude dump" })),
      h("p", { class: "muted", text: `A shared drop for notes and data between chats and accounts. Anything with a "Read and update" key can post; any key can read. Only staff see this tab. The newest ${DUMP_LIMITS.keep} dumps are kept.` }),
      h(
        "details",
        { class: "card dump-new" },
        h("summary", { text: "Post a dump yourself" }),
        h(
          "div",
          { class: "key-form" },
          h("div", {}, h("label", { htmlFor: title.id, text: "Title" }), title),
          h("div", {}, h("label", { htmlFor: tags.id, text: "Tags (commas between)" }), tags),
          h("div", {}, h("label", { htmlFor: to.id, text: "For" }), to)
        ),
        h("label", { htmlFor: body.id, text: "Data" }),
        body,
        h("div", { class: "row" }, post)
      ),
      tagBar,
      list
    );
    draw();
    return {
      el,
      async load() {
        try {
          dumps = (await api.listDumps()).dumps;
          if (tag && !dumps.some((d) => d.tags.includes(cleanTags(tag)[0]))) tag = "";
          draw();
        } catch (err) {
          fail4(err);
        }
      }
    };
  }
  var KEY_ACCESS = ["read", "write"];
  var KEY_ACCESS_LABEL = { read: "Read only", write: "Read and update" };
  function keyInstructions(apiUrl, secret, access) {
    const base = String(apiUrl || "").replace(/\/+$/, "");
    const lines = [
      "This is the admin to-do list for my Space Engineers server, Golden's Wasteland.",
      `Read it here: ${base}/api/agent?key=${secret}`,
      "That page lists every item with its id and explains how to use this key."
    ];
    if (access === "write") {
      lines.push(
        `You can also update it: send the key as "Authorization: Bearer ${secret}" (never in the URL when changing things).`,
        `Add an item: POST ${base}/api/agent/items with JSON {"section": "...", "text": "...", "status": "todo|doing|done", "note": "..."}`,
        `Change an item: PATCH ${base}/api/agent/items/<id> with any of status, text, note, appendNote, publicNote, public, section.`,
        "Keep new items private (public: false) unless I say players should see them.",
        "",
        "There's also a dump box for passing data between chats or accounts:",
        `Post one: POST ${base}/api/agent/dumps with JSON {"title": "...", "body": "...", "tags": ["s4"], "to": "who it's for"}`,
        `List them: GET ${base}/api/agent/dumps (add ?tag=... or ?to=... to filter). Read one: GET ${base}/api/agent/dumps/<id>?format=text`,
        "Tag dumps so the next chat can find them, and put what the data is in the title."
      );
    } else {
      lines.push(`Read the dump box too: ${base}/api/agent/dumps?key=${secret} lists them, and ${base}/api/agent/dumps/<id>?format=text&key=${secret} reads one.`);
    }
    return lines.join("\n");
  }
  function createKeysDesk({ api, onMessage, onAuthLost }) {
    let keys = [];
    const el = h("section", { class: "desk keys" });
    const list = h("ul", { class: "cards" });
    const fresh = h("div", { class: "key-fresh", attrs: { "aria-live": "polite" } });
    const fail4 = (err) => {
      if (err.status === 401 || err.status === 403) onAuthLost(err);
      else onMessage(err.message, "bad");
    };
    const label = h("input", { id: "key-label", maxLength: 60, placeholder: "e.g. second account", autocomplete: "off" });
    const access = h(
      "select",
      { id: "key-access" },
      KEY_ACCESS.map((value) => h("option", { value, text: KEY_ACCESS_LABEL[value], selected: value === "write" }))
    );
    const make = h("button", {
      type: "button",
      class: "btn",
      text: "Make a key",
      on: {
        click: async () => {
          make.disabled = true;
          try {
            const result = await api.createKey(label.value, access.value);
            keys = [result.key, ...keys];
            label.value = "";
            showSecret(result);
            draw();
          } catch (err) {
            fail4(err);
          } finally {
            make.disabled = false;
          }
        }
      }
    });
    function copyButton(textToCopy, labelText) {
      const button = h("button", {
        type: "button",
        class: "btn alt",
        text: labelText,
        on: {
          click: async () => {
            try {
              await navigator.clipboard.writeText(textToCopy);
              button.textContent = "Copied";
              setTimeout(() => {
                button.textContent = labelText;
              }, 2500);
            } catch {
              onMessage("Couldn't copy. Select the text and copy it by hand.", "warn");
            }
          }
        }
      });
      return button;
    }
    function showSecret({ key, secret, apiUrl }) {
      const message = keyInstructions(apiUrl || api.apiUrl, secret, key.access);
      clear(fresh).append(h(
        "div",
        { class: "card key-new" },
        h("h3", { text: `New key: ${key.label}` }),
        h("p", { text: "This is the only time the key is shown. Copy the message below and paste it into a chat on your other account. Treat it like a password." }),
        h("label", { htmlFor: "key-secret", text: "Key" }),
        h("input", { id: "key-secret", value: secret, readOnly: true, on: { focus: (e) => e.target.select() } }),
        h("label", { htmlFor: "key-message", text: "Message to paste" }),
        h("textarea", { id: "key-message", value: message, readOnly: true, rows: key.access === "write" ? 8 : 4, on: { focus: (e) => e.target.select() } }),
        h(
          "div",
          { class: "row" },
          copyButton(message, "Copy message"),
          copyButton(secret, "Copy key only"),
          h("button", { type: "button", class: "btn ghost", text: "Done, hide it", on: { click: () => clear(fresh) } })
        )
      ));
    }
    function card(key) {
      const revoke = twoStepButton("Revoke", "Really revoke?", async () => {
        try {
          await api.revokeKey(key.id);
          keys = keys.filter((k) => k.id !== key.id);
          draw();
          onMessage(`Revoked "${key.label}". It stops working right away.`, "ok");
        } catch (err) {
          fail4(err);
        }
      }, "btn ghost danger");
      return h(
        "li",
        { class: "card key-row", attrs: { "data-id": key.id } },
        h(
          "div",
          { class: "sg-top" },
          h("b", { text: key.label }),
          h("span", { class: `chip ${key.access === "write" ? "st-doing" : "st-todo"}`, text: KEY_ACCESS_LABEL[key.access] }),
          h("code", { text: key.hint })
        ),
        h("p", { class: "muted small", text: `Made ${timeAgo(key.createdAt)} by ${key.createdBy || "staff"}. ${key.lastUsedAt ? `Last used ${timeAgo(key.lastUsedAt)}.` : "Not used yet."}` }),
        h("div", { class: "row" }, revoke)
      );
    }
    function draw() {
      clear(list);
      if (!keys.length) list.append(h("li", { class: "card empty", text: "No keys yet." }));
      for (const key of keys) list.append(card(key));
    }
    el.append(
      h("div", { class: "desk-head" }, h("h2", { text: "Keys for other accounts" })),
      h("p", { class: "muted", text: `A key lets another account read this whole list (private items included) and the dump box. With "Read and update" it can also add and change items and post dumps. It can't delete items, touch suggestions or make keys. Revoke a key any time.` }),
      h(
        "div",
        { class: "card" },
        h(
          "div",
          { class: "key-form" },
          h("div", {}, h("label", { htmlFor: label.id, text: "Name it" }), label),
          h("div", {}, h("label", { htmlFor: access.id, text: "Access" }), access),
          h("div", { class: "row" }, make)
        )
      ),
      fresh,
      list
    );
    draw();
    return {
      el,
      async load() {
        try {
          keys = (await api.listKeys()).keys;
          draw();
        } catch (err) {
          fail4(err);
        }
      }
    };
  }
  var POLL_LIMITS = { questionMax: 200, noteMax: 600, optionsMax: 10, optionMax: 100 };
  var pollWhen = new Intl.DateTimeFormat(void 0, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  function pollMeta(poll) {
    const votes = `${poll.total} ${poll.total === 1 ? "vote" : "votes"}`;
    if (!poll.open) return `Closed · ${votes}`;
    return poll.closesAt ? `Open until ${pollWhen.format(new Date(poll.closesAt))} · ${votes}` : `Open · ${votes}`;
  }
  function pollOptions(poll, onPick) {
    const most = Math.max(0, ...poll.options.map((o) => o.votes));
    return h("ul", { class: "poll-opts" }, poll.options.map((o, i) => {
      const pct = poll.total ? Math.round(o.votes / poll.total * 100) : 0;
      const fill = h("span", { class: "poll-fill" });
      fill.style.width = `${pct}%`;
      const mine = poll.mine === i;
      const lead = !poll.open && poll.total && o.votes === most;
      const inner = [fill, h("span", { class: "poll-lbl", text: o.label }), mine ? h("span", { class: "chip st-done", text: "Your vote" }) : null, h("span", { class: "poll-n", text: `${pct}% (${o.votes})` })];
      const cls = `poll-opt${mine ? " mine" : ""}${lead ? " lead" : ""}`;
      return h("li", {}, onPick && poll.open
        ? h("button", { type: "button", class: cls, attrs: { "aria-pressed": mine ? "true" : "false" }, on: { click: () => onPick(i) } }, ...inner)
        : h("div", { class: cls }, ...inner));
    }));
  }
  function renderVotesPublic({ api, onMessage }) {
    const el = h("section", { class: "votes" });
    const list = h("ul", { class: "cards poll-list" });
    let polls = null;
    function card(poll) {
      const li = h("li", { class: `card poll${poll.open ? "" : " closed"}` },
        h("h3", { text: poll.question }),
        poll.note ? h("p", { class: "poll-note", text: poll.note }) : null,
        pollOptions(poll, async (i) => {
          try {
            const { poll: next } = await api.vote(poll.id, i);
            polls = polls.map((p) => p.id === next.id ? next : p);
            draw();
          } catch (err) {
            onMessage(err.message, "bad");
          }
        }),
        h("p", { class: "muted small", text: `${pollMeta(poll)}${poll.open ? " · Tap an option to vote. You can change your vote until it closes." : ""}` })
      );
      return li;
    }
    function draw() {
      clear(list);
      if (polls === null) list.append(h("li", { class: "loading", text: "Loading votes…" }));
      else if (!polls.length) list.append(h("li", { class: "card empty", text: "No votes right now. Check back soon." }));
      else for (const p of polls) list.append(card(p));
    }
    el.append(
      h("div", { class: "s-head" }, h("h2", { text: "Community votes" }), h("p", { class: "intro", text: "Have your say on what happens next on the server. One vote per person." })),
      list
    );
    draw();
    api.listPolls().then((r) => {
      polls = r.polls;
      draw();
    }).catch(() => {
      clear(list);
      list.append(h("li", { class: "card empty bad", text: "Can't reach the votes right now. Try again in a minute." }));
    });
    return el;
  }
  function createPollsDesk({ api, onMessage, onAuthLost }) {
    let polls = [];
    const el = h("section", { class: "desk polls" });
    const list = h("ul", { class: "cards poll-list" });
    const fail5 = (err) => {
      if (err.status === 401 || err.status === 403) onAuthLost(err);
      else onMessage(err.message, "bad");
    };
    const question = h("input", { id: "poll-q", maxLength: POLL_LIMITS.questionMax, placeholder: "e.g. Should Season 4 start on Friday or Saturday?", autocomplete: "off" });
    const note = h("textarea", { id: "poll-note", rows: 2, maxLength: POLL_LIMITS.noteMax, placeholder: "Optional: details players should know" });
    const options = h("textarea", { id: "poll-opts", rows: 4, placeholder: "Friday\nSaturday" });
    const closes = h("input", { id: "poll-closes", type: "datetime-local" });
    const post = h("button", { type: "button", class: "btn", text: "Post vote", on: { click: async () => {
      post.disabled = true;
      try {
        const body = { question: question.value, note: note.value, options: options.value.split("\n") };
        if (closes.value) body.closesAt = new Date(closes.value).getTime();
        const { poll } = await api.createPoll(body);
        polls = [poll, ...polls];
        question.value = "";
        note.value = "";
        options.value = "";
        closes.value = "";
        onMessage(`Posted "${poll.question}". Players can vote now.`, "ok");
        draw();
      } catch (err) {
        fail5(err);
      } finally {
        post.disabled = false;
      }
    } } });
    function card(poll) {
      const toggle = h("button", { type: "button", class: "btn alt", text: poll.status === "open" ? "Close vote" : "Reopen", on: { click: async () => {
        try {
          const patch = poll.status === "open" ? { status: "closed" } : { status: "open", closesAt: poll.closesAt && poll.closesAt <= Date.now() ? null : poll.closesAt };
          const { poll: next } = await api.updatePoll(poll.id, patch);
          polls = polls.map((p) => p.id === next.id ? next : p);
          draw();
        } catch (err) {
          fail5(err);
        }
      } } });
      const remove = twoStepButton("Delete", "Really delete?", async () => {
        try {
          await api.deletePoll(poll.id);
          polls = polls.filter((p) => p.id !== poll.id);
          draw();
        } catch (err) {
          fail5(err);
        }
      }, "btn ghost danger");
      return h("li", { class: `card poll${poll.open ? "" : " closed"}` },
        h("h3", { text: poll.question }),
        poll.note ? h("p", { class: "poll-note", text: poll.note }) : null,
        pollOptions(poll, null),
        h("p", { class: "muted small", text: pollMeta(poll) }),
        h("div", { class: "row" }, toggle, remove)
      );
    }
    function draw() {
      clear(list);
      if (!polls.length) list.append(h("li", { class: "card empty", text: "No votes yet. Post one above." }));
      for (const p of polls) list.append(card(p));
    }
    el.append(
      h("div", { class: "desk-head" }, h("h2", { text: "Community votes" })),
      h("p", { class: "muted", text: "Everyone can see this tab and vote; only staff can post, close or delete votes. One vote per person (per internet connection), and players can change their vote until it closes." }),
      h("details", { class: "card dump-new poll-new", attrs: { open: "" } },
        h("summary", { text: "Post a new vote" }),
        h("div", { class: "poll-form" },
          h("div", {}, h("label", { htmlFor: question.id, text: "Question" }), question),
          h("div", {}, h("label", { htmlFor: options.id, text: "Options (one per line, 2 to 10)" }), options),
          h("div", {}, h("label", { htmlFor: note.id, text: "Note (optional)" }), note),
          h("div", {}, h("label", { htmlFor: closes.id, text: "Closes (optional, your time)" }), closes)
        ),
        h("div", { class: "row" }, post)
      ),
      list
    );
    draw();
    return {
      el,
      async load() {
        try {
          polls = (await api.adminPolls()).polls;
          draw();
        } catch (err) {
          fail5(err);
        }
      }
    };
  }
  var ASSISTANT_KEY = "gwAssistantPair";
  function readAssistantPair() {
    try {
      const [key, port] = (localStorage.getItem(ASSISTANT_KEY) || "").split("@");
      return key ? { key, port: Number(port) || 8765 } : null;
    } catch {
      return null;
    }
  }
  function createAssistantDesk() {
    const el = h("section", { class: "desk assistant-desk" });
    const area = h("div", {});
    let ui = null;
    let pair = null;
    function help(unpaired) {
      const page = `http://127.0.0.1:${pair?.port || 8765}`;
      return h(
        "div",
        {},
        h("h3", { text: unpaired && pair ? "Pair this browser again" : "Start the assistant on this computer" }),
        h("p", { class: "muted", text: "The assistant runs on your own computer with your local Nemotron model, so it costs no tokens. This tab is just a window onto it." }),
        h(
          "ol",
          {},
          h("li", {}, h("a", { href: "assistant/gw_assistant.py", attrs: { download: "gw_assistant.py" }, text: "Download gw_assistant.py" }), " (once). It only needs Python, which macOS already has."),
          h("li", { text: "Make sure Ollama or LM Studio is running with Nemotron loaded." }),
          h("li", {}, "In Terminal, go to the folder you want it to work in and start it: ", h("code", { text: "python3 ~/Downloads/gw_assistant.py" })),
          h("li", { text: "On the page that opens, click “Open on the GW hub”. That pairs this tab with it, and you only do it once per browser." })
        ),
        h("p", { class: "muted small", text: "Safari can block websites from talking to programs on your own computer. If this tab stays stuck while the assistant is running, use Chrome or Firefox, or use the assistant's own page." }),
        h(
          "div",
          { class: "row" },
          h("button", { type: "button", class: "btn", text: "Try again", on: { click: () => start(true) } }),
          h("a", { class: "btn ghost", href: page, attrs: { target: "_blank", rel: "noopener" }, text: "Open the assistant's own page" })
        )
      );
    }
    function start(force) {
      pair = readAssistantPair();
      if (!window.GWAssistant) {
        area.replaceChildren(h("p", { class: "card bad", text: "The assistant part of this page didn't load. Reload the page." }));
        return;
      }
      if (!pair) {
        ui?.stop();
        ui = null;
        area.replaceChildren(h("div", { class: "gwa-offline" }, help(false)));
        return;
      }
      if (ui && !force) return ui.refresh();
      ui?.stop();
      ui = window.GWAssistant.mount(area, { base: `http://127.0.0.1:${pair.port}`, token: pair.key, pairHelp: help });
    }
    el.append(
      h("div", { class: "desk-head" }, h("h2", { text: "Assistant" })),
      h("p", { class: "muted", text: "Your own Claude-style helper running on Nemotron on this computer. It reads and edits files and runs commands in the folder you start it in, and asks before it changes anything. Only staff see this tab." }),
      area
    );
    return { el, load: () => start(false), pause: () => ui?.stop() };
  }
  var TOKEN_KEY = "gwHubToken";
  var ROUTES = ["season", "season3", "suggestions", "votes", "donate", "keys", "dumps", "assistant"];
  var STAFF_ROUTES = ["keys", "dumps", "assistant"];
  var SIGNED_OUT = "Your staff sign-in ended. Sign in again.";
  var SIGNIN_ERRORS = {
    state: "Sign-in took too long or started in another tab. Try again.",
    cancelled: "Sign-in was cancelled.",
    discord: "Discord didn't let the sign-in through. Try again in a minute."
  };
  var memoryToken = "";
  var token = {
    get() {
      try {
        return localStorage.getItem(TOKEN_KEY) || memoryToken;
      } catch {
        return memoryToken;
      }
    },
    set(value) {
      memoryToken = value;
      try {
        localStorage.setItem(TOKEN_KEY, value);
      } catch {
        memoryToken = value;
      }
    },
    clear() {
      memoryToken = "";
      try {
        localStorage.removeItem(TOKEN_KEY);
      } catch {
        memoryToken = "";
      }
    }
  };
  var state = {
    api: null,
    config: {},
    staff: null,
    localSignedIn: false,
    preview: false,
    publicData: null,
    publicError: null,
    editor: null,
    desk: null,
    donations: null,
    keys: null,
    dumps: null,
    polls: null,
    assistant: null,
    renderId: 0
  };
  var $ = (id) => document.getElementById(id);
  function flash(text, kind = "ok") {
    const box = $("flash");
    const note = h(
      "div",
      { class: `flash ${kind}`, attrs: { role: kind === "bad" ? "alert" : "status" } },
      h("p", { text }),
      h("button", { type: "button", class: "btn ghost icon", text: "×", attrs: { "aria-label": "Dismiss" }, on: { click: () => note.remove() } })
    );
    box.append(note);
    while (box.children.length > 3) box.firstElementChild.remove();
    if (kind === "ok") setTimeout(() => note.remove(), 6e3);
  }
  async function loadConfig() {
    if (window.GW_CONFIG) return window.GW_CONFIG;
    try {
      const res = await fetch("config.json", { cache: "no-store" });
      if (res.ok) return await res.json();
    } catch {
      return {};
    }
    return {};
  }
  function currentRoute() {
    const route = location.hash.slice(1);
    if (STAFF_ROUTES.includes(route) && !(state.staff && !state.preview)) return "season";
    return ROUTES.includes(route) ? route : "season";
  }
  function goTo(route) {
    history.replaceState(null, "", `${location.pathname}${location.search}#${route}`);
  }
  function safeDecode(text) {
    try {
      return decodeURIComponent(text);
    } catch {
      return "";
    }
  }
  function readSignInFragment() {
    const hash = location.hash.slice(1);
    if (hash.startsWith("signin=")) {
      const value = safeDecode(hash.slice(7));
      if (value) token.set(value);
      else flash(SIGNIN_ERRORS.discord, "bad");
    } else if (hash.startsWith("signin-denied=")) {
      const id = safeDecode(hash.slice(14)).replace(/\D/g, "") || "unknown";
      flash(`That Discord account isn't on the staff list (ID ${id}). If it's yours, add ${id} or your Discord username to ADMIN_IDS in the gw-hub Worker settings.`, "warn");
    } else if (hash.startsWith("signin-error=")) {
      flash(SIGNIN_ERRORS[hash.slice(13)] || "Sign-in didn't work. Try again.", "bad");
    } else if (hash.startsWith("assistant-pair=")) {
      const value = safeDecode(hash.slice(15));
      if (/^[\w-]{20,}@\d{2,5}$/.test(value)) {
        try {
          localStorage.setItem(ASSISTANT_KEY, value);
          flash(state.staff || signedIn() ? "This browser is now paired with your assistant." : "Paired with your assistant. Sign in as staff to use the Assistant tab.");
        } catch {
          flash("This browser won't let the page save the pairing. Allow site data for this page and try again.", "bad");
        }
      } else {
        flash("That pairing link didn't look right. Click Open on the GW hub on the assistant's page again.", "bad");
      }
      state.assistant?.load();
      goTo("assistant");
      return true;
    } else if (state.api.localSignIn && hash === state.api.localSignIn) {
      state.api.signIn();
      state.localSignedIn = true;
    } else {
      return false;
    }
    goTo("season");
    return true;
  }
  function signedIn() {
    return state.api.localSignIn ? state.localSignedIn : Boolean(token.get());
  }
  function dropStaff() {
    token.clear();
    state.api.signOut?.();
    state.localSignedIn = false;
    state.staff = null;
    state.preview = false;
    state.editor = null;
    state.desk = null;
    state.donations = null;
    state.keys = null;
    state.dumps = null;
    state.polls = null;
    state.assistant?.pause();
    state.assistant = null;
    state.publicData = null;
  }
  function authLost() {
    dropStaff();
    flash(SIGNED_OUT, "warn");
    render();
  }
  async function startStaff() {
    if (!signedIn()) return;
    try {
      state.staff = await state.api.me();
    } catch (err) {
      if (err.status === 401 || err.status === 403) {
        dropStaff();
        flash(SIGNED_OUT, "warn");
      } else {
        flash(err.message, "bad");
      }
    }
  }
  async function loadStaff() {
    const data = await state.api.adminState();
    state.editor = createSeasonEditor({
      api: state.api,
      initial: data.season,
      onMessage: flash,
      onAuthLost: authLost,
      onSectionsChanged: (sections) => state.desk?.setSections(sections)
    });
    state.desk = createSuggestionsDesk({
      api: state.api,
      suggestions: data.suggestions,
      sections: data.season.doc.sections,
      beforeChecklist: () => state.editor.flushNow(),
      onSeason: (season) => {
        state.editor.replace(season);
        state.desk.setSections(season.doc.sections);
      },
      onMessage: flash,
      onAuthLost: authLost
    });
    state.donations = createDonationsEditor({ api: state.api, initial: data.donations, onMessage: flash, onAuthLost: authLost });
    state.keys = createKeysDesk({ api: state.api, onMessage: flash, onAuthLost: authLost });
    state.dumps = createDumpsDesk({ api: state.api, onMessage: flash, onAuthLost: authLost });
    state.polls = createPollsDesk({ api: state.api, onMessage: flash, onAuthLost: authLost });
  }
  function staffView(route) {
    if (route === "assistant") {
      state.assistant ||= createAssistantDesk();
      state.assistant.load();
      return state.assistant.el;
    }
    state.assistant?.pause();
    if (route === "season" || route === "season3") {
      state.editor.showSeason(route === "season3" ? "3" : "4");
      return state.editor.el;
    }
    if (route === "suggestions") return state.desk.el;
    if (route === "donate") return state.donations.el;
    if (route === "votes") {
      state.polls.load();
      return state.polls.el;
    }
    if (route === "keys") {
      state.keys.load();
      return state.keys.el;
    }
    state.dumps.load();
    return state.dumps.el;
  }
  async function loadPublic() {
    try {
      state.publicData = await state.api.getPublic();
      state.publicError = null;
    } catch (err) {
      state.publicData = null;
      state.publicError = err;
    }
  }
  function retryPublic() {
    state.publicError = null;
    state.publicData = null;
    render();
  }
  function markTabs(route) {
    for (const link of document.querySelectorAll(".tabs a[data-route]")) {
      if (link.dataset.route === route) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    }
  }
  function renderStaffBar() {
    const bar = $("staffbar");
    clear(bar);
    bar.hidden = !state.staff;
    document.body.classList.toggle("is-staff", Boolean(state.staff) && !state.preview);
    if (!state.staff) return;
    if (state.preview) {
      bar.append(
        h("span", { text: "You're seeing exactly what players see." }),
        h("button", { type: "button", class: "btn alt", text: "Back to staff view", on: { click: () => {
          state.preview = false;
          render();
        } } })
      );
      return;
    }
    bar.append(
      h("span", {}, "Staff view, signed in as ", h("b", { text: state.staff.name })),
      h(
        "div",
        { class: "row" },
        h("button", {
          type: "button",
          class: "btn ghost",
          text: "View as player",
          on: { click: async () => {
            await state.editor?.flushNow();
            state.preview = true;
            state.publicData = null;
            render();
          } }
        }),
        h("button", {
          type: "button",
          class: "btn ghost",
          text: "Sign out",
          on: { click: async () => {
            await state.editor?.flushNow();
            dropStaff();
            flash("Signed out.", "ok");
            render();
          } }
        })
      )
    );
  }
  function renderFooter() {
    const link = $("foot-staff");
    link.hidden = Boolean(state.staff);
    link.href = state.api.loginUrl();
    link.textContent = state.api.signInLabel || "Staff sign-in";
  }
  function offlineSeason() {
    return h(
      "div",
      { class: "card empty bad" },
      h("p", { text: "Can't reach the server list right now. Try again in a minute." }),
      h("button", { type: "button", class: "btn ghost", text: "Try again", on: { click: retryPublic } })
    );
  }
  async function render() {
    const id = ++state.renderId;
    const route = currentRoute();
    const view = $("view");
    markTabs(route);
    renderStaffBar();
    renderFooter();
    if (state.staff && !state.preview) {
      if (!state.editor) {
        view.replaceChildren(h("p", { class: "loading", text: "Loading the staff view…" }));
        try {
          await loadStaff();
        } catch (err) {
          if (err.status === 401 || err.status === 403) return authLost();
          if (id === state.renderId) view.replaceChildren(offlineSeason());
          return;
        }
      }
      if (id !== state.renderId) return;
      view.replaceChildren(staffView(route));
      return;
    }
    if (!state.publicData && !state.publicError) {
      view.replaceChildren(h("p", { class: "loading", text: "Loading the Season 4 list…" }));
      await loadPublic();
    }
    if (id !== state.renderId) return;
    if (route === "season" || route === "season3") {
      const pub = state.publicData?.[route === "season3" ? "season3" : "season"];
      view.replaceChildren(state.publicError || !pub ? offlineSeason() : renderSeasonPublic(pub, Date.now()));
    } else if (route === "votes") {
      view.replaceChildren(renderVotesPublic({ api: state.api, onMessage: flash }));
    } else if (route === "donate") {
      view.replaceChildren(renderDonationsPublic(state.publicData?.donations, { offline: Boolean(state.publicError), onRetry: retryPublic }));
    } else {
      view.replaceChildren(renderSuggestionsPublic({
        suggestions: state.publicData?.suggestions,
        api: state.api,
        offline: Boolean(state.publicError),
        onRetry: retryPublic
      }));
    }
  }
  async function onHashChange() {
    if (readSignInFragment()) await startStaff();
    render();
  }
  function setLinks() {
    const { tradeUrl, optimizerUrl } = state.config;
    for (const [ids, url] of [[["lnk-trade", "foot-trade"], tradeUrl], [["lnk-opt", "foot-opt"], optimizerUrl]]) {
      if (url) for (const id of ids) $(id).href = url;
    }
  }
  async function boot(createApi) {
    state.config = await loadConfig();
    state.api = createApi(state.config, () => token.get());
    setLinks();
    readSignInFragment();
    await startStaff();
    window.addEventListener("hashchange", onHashChange);
    window.addEventListener("beforeunload", (event) => {
      if (state.editor?.dirty || state.donations?.dirty) {
        event.preventDefault();
        event.returnValue = "";
      }
    });
    setInterval(() => tickCountdowns(document, Date.now()), 3e4);
    await render();
  }
  boot((config, getToken) => createHttpApi({ baseUrl: config.apiUrl, getToken }));
})();
