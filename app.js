/**
 * Study SPA — app.js
 * Pure HTML/CSS/JS (no frameworks). Works offline with optional sw.js.
 * Assumes index.html has 5 views with IDs: view-cargar, view-banco, view-examen, view-flashcards, view-config
 * and nav buttons with [data-nav] pointing to those IDs. If not, see README for required hooks.
 *
 * Major modules:
 *  - Store (LocalStorageProvider, IndexedDBProvider) with a common interface
 *  - CSV parser & validators
 *  - Router (tabs), Toasts, Theming
 *  - Banco (filter/search, CRUD minimal)
 *  - Examen (MC/VF/Matching with instant feedback + justification)
 *  - Flashcards (flip, sé/no sé, metrics)
 *  - Backup (export/import JSON), PWA registration
 *
 * Accessibility: keyboard-friendly, aria-live for feedback, focus management.
 */
(function () {
  "use strict";

  /***********************
   * Utilities & Helpers *
   ***********************/
  const $ = (sel, ctx=document) => ctx.querySelector(sel);
  const $$ = (sel, ctx=document) => Array.from(ctx.querySelectorAll(sel));
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));

  const uid = () => Math.random().toString(36).slice(2) + Date.now().toString(36);

  const clamp = (n, min, max) => Math.max(min, Math.min(max, n));

  // Simple event delegation
  function on(el, evt, selector, handler) {
    el.addEventListener(evt, (e) => {
      const target = e.target.closest(selector);
      if (target) handler(e, target);
    });
  }

  // Toasts
  const Toast = (() => {
    let region = $("#toast-region");
    if (!region) {
      region = document.createElement("div");
      region.id = "toast-region";
      region.setAttribute("aria-live", "polite");
      region.setAttribute("aria-atomic", "true");
      region.className = "toasts";
      document.body.appendChild(region);
    }
    function show(message, type="info", timeout=3000) {
      const t = document.createElement("div");
      t.className = `toast ${type}`;
      t.role = "status";
      t.tabIndex = -1;
      t.textContent = message;
      region.appendChild(t);
      setTimeout(() => {
        t.classList.add("show");
        setTimeout(() => {
          t.classList.remove("show");
          setTimeout(() => t.remove(), 300);
        }, timeout);
      }, 10);
    }
    return { show };
  })();

  /********************
   * Theme management *
   ********************/
  const Theme = (() => {
    const root = document.documentElement;
    function apply(settings) {
      if (!settings) return;
      if (settings.theme?.primary) root.style.setProperty("--color-primario", settings.theme.primary);
      if (settings.theme?.secondary) root.style.setProperty("--color-secundario", settings.theme.secondary);
      document.documentElement.dataset.theme = settings.theme?.mode || "light";
    }
    return { apply };
  })();

  /************************
   * Storage Abstraction  *
   ************************/
  const DEFAULT_DB = {
    questions: [],   // array of Question
    flashcards: [],  // array of Flashcard
    settings: {
      storage: "local", // 'local' | 'indexed'
      theme: {
        primary: "#4f46e5",
        secondary: "#06b6d4",
        mode: "light"
      }
    }
  };

  class LocalStorageProvider {
    constructor(key="study_spa_db") { this.key = key; }
    async load() {
      const raw = localStorage.getItem(this.key);
      if (!raw) return structuredClone(DEFAULT_DB);
      try { return JSON.parse(raw); } catch { return structuredClone(DEFAULT_DB); }
    }
    async save(db) { localStorage.setItem(this.key, JSON.stringify(db)); }
    async clear() { localStorage.removeItem(this.key); }
  }

  class IndexedDBProvider {
    constructor(dbName="study_spa_idb", storeName="app") {
      this.dbName = dbName; this.storeName = storeName;
    }
    async _open() {
      return await new Promise((resolve, reject) => {
        const req = indexedDB.open(this.dbName, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(this.storeName)) {
            db.createObjectStore(this.storeName);
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }
    async load() {
      const db = await this._open();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(this.storeName, "readonly");
        const store = tx.objectStore(this.storeName);
        const g = store.get("db");
        g.onsuccess = () => resolve(g.result || structuredClone(DEFAULT_DB));
        g.onerror = () => reject(g.error);
      });
    }
    async save(data) {
      const db = await this._open();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(this.storeName, "readwrite");
        const store = tx.objectStore(this.storeName);
        const p = store.put(data, "db");
        p.onsuccess = () => resolve();
        p.onerror = () => reject(p.error);
      });
    }
    async clear() {
      const db = await this._open();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(this.storeName, "readwrite");
        const store = tx.objectStore(this.storeName);
        const c = store.delete("db");
        c.onsuccess = () => resolve();
        c.onerror = () => reject(c.error);
      });
    }
  }

  const Store = (() => {
    let provider = new LocalStorageProvider();
    let db = structuredClone(DEFAULT_DB);

    async function init() {
      db = await provider.load();
      Theme.apply(db.settings);
      return db;
    }

    function getDB() { return db; }
    async function setDB(newdb) { db = newdb; await provider.save(db); }
    async function update(mutator) { mutator(db); await provider.save(db); }

    async function chooseProvider(kind) {
      if (kind === "indexed") provider = new IndexedDBProvider();
      else provider = new LocalStorageProvider();
      await provider.save(db); // persist to chosen provider
      await persistSettings({ storage: kind });
      Toast.show(`Almacenamiento: ${kind === "indexed" ? "IndexedDB" : "LocalStorage"}`, "info");
    }

    async function persistSettings(patch) {
      db.settings = { ...db.settings, ...patch, theme: { ...db.settings.theme, ...(patch.theme||{}) } };
      await provider.save(db);
    }

    return { init, getDB, setDB, update, chooseProvider, persistSettings };
  })();

  /*****************
   * CSV utilities *
   *****************/
  const CSV = (() => {
    // Minimal CSV parser: supports commas, quotes, escaped quotes ("") and newlines.
    function parse(text) {
      const rows = [];
      let i = 0, field = "", row = [], inQuotes = false;
      while (i < text.length) {
        const char = text[i];
        if (inQuotes) {
          if (char === '"') {
            if (text[i+1] === '"') { field += '"'; i += 2; continue; }
            inQuotes = false; i++; continue;
          } else { field += char; i++; continue; }
        } else {
          if (char === '"') { inQuotes = true; i++; continue; }
          if (char === ",") { row.push(field); field = ""; i++; continue; }
          if (char === "\n" || char === "\r") {
            // normalize CRLF/CR
            // finalize row only at \n, but also handle \r\n
            if (char === "\r" && text[i+1] === "\n") i++;
            row.push(field); field = "";
            rows.push(row); row = [];
            i++; continue;
          }
          field += char; i++; continue;
        }
      }
      // trailing field
      row.push(field);
      rows.push(row);
      // Strip BOM if present in first field
      if (rows.length && rows[0].length && rows[0][0].charCodeAt(0) === 0xFEFF) {
        rows[0][0] = rows[0][0].slice(1);
      }
      // Drop empty last row
      if (rows.length && rows[rows.length-1].every(c => c === "")) rows.pop();
      return rows;
    }

    const REQUIRED_Q = ["id","asignatura","tipo","enunciado","opciones","respuestas_correctas","justificacion","dificultad","etiquetas"];
    const REQUIRED_F = ["id","asignatura","frente","dorso","explicacion","etiquetas"];

    function validateHeaders(hdrs, type) {
      const expected = type === "preguntas" ? REQUIRED_Q : REQUIRED_F;
      const ok = expected.every((h,idx) => (hdrs[idx]||"").trim().toLowerCase() === h);
      if (!ok) {
        const got = hdrs.map(h => h.trim().toLowerCase());
        throw new Error(`Cabeceras inválidas. Esperadas: ${expected.join(", ")}. Recibidas: ${got.join(", ")}.`);
      }
    }

    function parseQuestions(rows) {
      const errors = [];
      const items = [];
      const hdrs = rows[0].map(h => h.trim().toLowerCase());
      validateHeaders(hdrs, "preguntas");
      for (let r = 1; r < rows.length; r++) {
        const line = rows[r];
        if (line.length < REQUIRED_Q.length) {
          errors.push({ line: r+1, reason: "Cantidad de columnas insuficiente" });
          continue;
        }
        try {
          const [id, asignatura, tipo, enunciado, opciones, respuestas, justificacion, dificultad, etiquetas] = line;
          if (!asignatura) throw new Error("Asignatura obligatoria");
          if (!["mc","vf","matching"].includes(tipo)) throw new Error(`Tipo inválido: ${tipo}`);
          const q = {
            id: id || uid(),
            asignatura: asignatura.trim(),
            tipo: tipo.trim(),
            enunciado: enunciado.trim(),
            opciones: [],
            respuestas_correctas: null,
            justificacion: justificacion?.trim() || "",
            dificultad: (dificultad||"").trim() || "media",
            etiquetas: (etiquetas||"").split("|").map(s=>s.trim()).filter(Boolean),
            createdAt: Date.now(),
            updatedAt: Date.now(),
          };
          if (q.tipo === "mc") {
            q.opciones = (opciones||"").split("||").map(s=>s.trim()).filter(Boolean);
            let ans = (respuestas||"").trim();
            if (!ans) throw new Error("respuestas_correctas requerido para MC");
            // accept "0|2" or "A|C"
            const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");
            q.respuestas_correctas = ans.split("|").map(s=>s.trim()).map(x => {
              if (/^\d+$/.test(x)) return parseInt(x,10);
              const idx = letters.indexOf(x.toUpperCase());
              if (idx === -1) throw new Error(`Índice de respuesta inválido: ${x}`);
              return idx;
            });
          } else if (q.tipo === "vf") {
            q.opciones = ["Verdadero","Falso"];
            const ans = (respuestas||"").trim().toUpperCase();
            if (!["V","F","VERDADERO","FALSO"].includes(ans)) throw new Error("respuestas_correctas debe ser V o F");
            q.respuestas_correctas = ["V","VERDADERO"].includes(ans) ? "V" : "F";
          } else if (q.tipo === "matching") {
            // opciones: "A=>a||B=>b"
            const pairs = (opciones||"").split("||").map(s=>s.trim()).filter(Boolean);
            q.opciones = pairs.map(p => {
              const [t, d] = p.split("=>").map(x=>x.trim());
              if (!t || !d) throw new Error(`Par inválido en opciones: ${p}`);
              return { termino: t, definicion: d };
            });
            const correctPairs = (respuestas||"").split("||").map(s=>s.trim()).filter(Boolean);
            q.respuestas_correctas = correctPairs.map(p => {
              const [t, d] = p.split("=>").map(x=>x.trim());
              if (!t || !d) throw new Error(`Par inválido en respuestas_correctas: ${p}`);
              return { termino: t, definicion: d };
            });
          }
          items.push(q);
        } catch (err) {
          errors.push({ line: r+1, reason: err.message });
        }
      }
      return { items, errors };
    }

    function parseFlashcards(rows) {
      const errors = [];
      const items = [];
      const hdrs = rows[0].map(h => h.trim().toLowerCase());
      validateHeaders(hdrs, "flashcards");
      for (let r = 1; r < rows.length; r++) {
        const line = rows[r];
        if (line.length < REQUIRED_F.length) {
          errors.push({ line: r+1, reason: "Cantidad de columnas insuficiente" });
          continue;
        }
        try {
          const [id, asignatura, frente, dorso, explicacion, etiquetas] = line;
          if (!asignatura) throw new Error("Asignatura obligatoria");
          const fc = {
            id: id || uid(),
            asignatura: asignatura.trim(),
            frente: (frente||"").trim(),
            dorso: (dorso||"").trim(),
            explicacion: (explicacion||"").trim(),
            etiquetas: (etiquetas||"").split("|").map(s=>s.trim()).filter(Boolean),
            createdAt: Date.now(),
            updatedAt: Date.now(),
          };
          items.push(fc);
        } catch (err) {
          errors.push({ line: r+1, reason: err.message });
        }
      }
      return { items, errors };
    }

    return { parse, parseQuestions, parseFlashcards };
  })();

  /*********
   * Router *
   *********/
  const Router = (() => {
    function show(id) {
      $$(".view").forEach(v => v.hidden = true);
      const el = document.getElementById(id) || document.querySelector(`[data-view="${id}"]`);
      if (el) el.hidden = false;

      // set aria-current on nav
      $$("[data-nav]").forEach(btn => {
        const target = btn.getAttribute("data-nav");
        if (target === id) btn.setAttribute("aria-current", "page");
        else btn.removeAttribute("aria-current");
      });
      window.location.hash = id;
    }
    function init() {
      // nav buttons
      on(document, "click", "[data-nav]", (e, btn) => {
        e.preventDefault();
        show(btn.getAttribute("data-nav"));
      });
      // open from hash
      const target = (location.hash || "#view-cargar").replace("#","");
      show(target);
    }
    return { init, show };
  })();

  /*************
   * BANK VIEW *
   *************/
  const Bank = (() => {
    let state = { page: 1, perPage: 10, filters: { asignatura: "", tipo: "", dificultad: "", text: "" } };

    function unique(list, prop) { return Array.from(new Set(list.map(x => (x[prop]||"").trim()))).filter(Boolean).sort(); }

    function populateFilters() {
      const db = Store.getDB();
      const asignaturas = unique([...db.questions, ...db.flashcards], "asignatura");
      const sel1 = $("#filter-asignatura");
      if (sel1) {
        sel1.innerHTML = `<option value="">Todas</option>` + asignaturas.map(a => `<option value="${a}">${a}</option>`).join("");
      }
    }

    function applyFilters() {
      const db = Store.getDB();
      const all = db.questions;
      const { asignatura, tipo, dificultad, text } = state.filters;
      const T = (s) => s.toLowerCase();
      const filtered = all.filter(q => {
        if (asignatura && q.asignatura !== asignatura) return false;
        if (tipo && q.tipo !== tipo) return false;
        if (dificultad && q.dificultad !== dificultad) return false;
        if (text) {
          const hay = [q.enunciado, q.justificacion, ...(q.etiquetas||[])].join(" ").toLowerCase().includes(T(text));
          if (!hay) return false;
        }
        return true;
      });
      return filtered;
    }

    function render() {
      populateFilters();
      const tbody = $("#banco-tbody");
      const count = $("#banco-count");
      const list = applyFilters();
      if (count) count.textContent = `${list.length} resultados`;
      if (!tbody) return;

      // pagination
      const start = (state.page - 1) * state.perPage;
      const pageItems = list.slice(start, start + state.perPage);

      tbody.innerHTML = pageItems.map(q => `
        <tr data-id="${q.id}">
          <td>${q.asignatura}</td>
          <td>${q.tipo.toUpperCase()}</td>
          <td>${q.dificultad||"—"}</td>
          <td title="${escapeHtml(q.enunciado)}">${escapeHtml(q.enunciado).slice(0,80)}${q.enunciado.length>80?"…":""}</td>
          <td>
            <button class="btn-link" data-action="view">Ver</button>
            <button class="btn-link" data-action="edit">Editar</button>
            <button class="btn-link danger" data-action="del">Eliminar</button>
          </td>
        </tr>
      `).join("");

      // pagination UI (simple)
      const pag = $("#banco-pagination");
      if (pag) {
        const pages = Math.max(1, Math.ceil(list.length / state.perPage));
        pag.innerHTML = `
          <button data-act="prev" ${state.page<=1?"disabled":""}>Anterior</button>
          <span> ${state.page} / ${pages} </span>
          <button data-act="next" ${state.page>=pages?"disabled":""}>Siguiente</button>
        `;
      }
    }

    function escapeHtml(s){return (s||"").replace(/[&<>"']/g, m => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));}

    function bind() {
      // filters
      ["filter-asignatura","filter-tipo","filter-dificultad","filter-text"].forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        el.addEventListener("input", () => {
          state.filters.asignatura = $("#filter-asignatura")?.value || "";
          state.filters.tipo = $("#filter-tipo")?.value || "";
          state.filters.dificultad = $("#filter-dificultad")?.value || "";
          state.filters.text = $("#filter-text")?.value.trim() || "";
          state.page = 1; render();
        });
      });
      $("#filter-reset")?.addEventListener("click", () => {
        state = { page:1, perPage:10, filters: {asignatura:"", tipo:"", dificultad:"", text:""} };
        ["filter-asignatura","filter-tipo","filter-dificultad","filter-text"].forEach(id => { const el = document.getElementById(id); if (el) el.value = ""; });
        render();
      });

      // row actions
      on(document, "click", "#banco-tbody [data-action]", async (e, btn) => {
        const id = btn.closest("tr").dataset.id;
        const action = btn.getAttribute("data-action");
        const db = Store.getDB();
        const q = db.questions.find(x => x.id === id);
        if (!q) return;
        if (action === "view") {
          alert(`Enunciado:\n${q.enunciado}\n\nJustificación:\n${q.justificacion||"—"}`);
        } else if (action === "edit") {
          const newEn = prompt("Editar enunciado:", q.enunciado);
          if (newEn != null) {
            await Store.update(db => {
              const qq = db.questions.find(x => x.id === id);
              qq.enunciado = newEn;
              qq.updatedAt = Date.now();
            });
            Toast.show("Pregunta actualizada", "info");
            render();
          }
        } else if (action === "del") {
          if (confirm("¿Eliminar pregunta?")) {
            await Store.update(db => {
              db.questions = db.questions.filter(x => x.id !== id);
            });
            Toast.show("Eliminada", "info");
            render();
          }
        }
      });

      on(document, "click", "#banco-pagination [data-act]", (e, b) => {
        const act = b.getAttribute("data-act");
        const list = applyFilters();
        const pages = Math.max(1, Math.ceil(list.length / state.perPage));
        if (act === "prev") state.page = clamp(state.page-1,1,pages);
        if (act === "next") state.page = clamp(state.page+1,1,pages);
        render();
      });
    }

    function init() { bind(); render(); }
    function refresh() { render(); }

    return { init, refresh };
  })();

  /**************
   * LOAD/IMPORT *
   **************/
  const Importer = (() => {
    let modeEl, typeEl, fileEl, reportEl, btnEl;

    function init() {
      modeEl = $("#import-mode");
      typeEl = $("#import-type");
      fileEl = $("#csv-file");
      reportEl = $("#import-report");
      btnEl = $("#import-btn");

      if (!btnEl || !fileEl || !typeEl) return;

      btnEl.addEventListener("click", async () => {
        if (!fileEl.files || !fileEl.files[0]) { Toast.show("Elegí un archivo CSV", "error"); return; }
        const txt = await fileEl.files[0].text();
        const rows = CSV.parse(txt);
        const isQuestions = (typeEl.value === "preguntas");
        let parsed;
        try {
          parsed = isQuestions ? CSV.parseQuestions(rows) : CSV.parseFlashcards(rows);
        } catch (err) {
          renderReport({ items: [], errors: [{ line: 1, reason: err.message }] });
          return;
        }

        const errors = parsed.errors;
        const how = (modeEl?.value || "append");
        const dbNow = Store.getDB();

        await Store.update(db => {
          if (isQuestions) {
            db.questions = (how === "replace") ? parsed.items : dedup([...db.questions, ...parsed.items], "id");
          } else {
            db.flashcards = (how === "replace") ? parsed.items : dedup([...db.flashcards, ...parsed.items], "id");
          }
        });

        renderReport(parsed);
        Bank.refresh();
        Exam.refreshSelectors();
        Flashcards.refreshSelectors();

        Toast.show(`${isQuestions?"Preguntas":"Flashcards"} importadas: ${parsed.items.length - errors.length}${errors.length?` — con ${errors.length} errores`:""}`, errors.length ? "warn" : "success");
      });
    }

    function renderReport({ items, errors }) {
      if (!reportEl) return;
      reportEl.innerHTML = `
        <div class="import-report">
          <div><strong>Total filas:</strong> ${items.length + errors.length}</div>
          <div><strong>Válidas:</strong> ${items.length}</div>
          <div><strong>Errores:</strong> ${errors.length}</div>
          ${errors.length ? `
          <details open>
            <summary>Ver errores</summary>
            <ul>${errors.map(e => `<li>Línea ${e.line}: ${escapeHtml(e.reason||"Error")}</li>`).join("")}</ul>
          </details>` : ""}
        </div>
      `;
    }

    function dedup(arr, key) {
      const map = new Map();
      arr.forEach(x => map.set(x[key], x));
      return Array.from(map.values());
    }

    function escapeHtml(s){return (s||"").replace(/[&<>"']/g, m => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));}

    return { init };
  })();

  /*********
   * EXAM  *
   *********/
  const Exam = (() => {
    let setupForm, subjectSel, numQ, timeInput, shuffleEl, startBtn, startAllBtn;
    let areaEl, headerSubjectEl, enunciadoEl, opcionesEl, feedbackEl, btnResp, btnSig, btnMark, progEl, timerEl, timebarEl;
    let summaryEl, sumScoreEl, sumTotalEl, sumPctEl, sumTimeEl, sumErrorsEl, retryBtn, resetBtn;
    let currentDeck = [], currentIndex = 0, currentQuestion = null, chosen = null, marked = new Set();
    let timerId = null, endAt = 0, answers = [], examDurationMs = 0;

    function init() {
      setupForm = $("#exam-setup");
      subjectSel = $("#exam-subject");
      numQ = $("#exam-count");
      timeInput = $("#exam-time");
      shuffleEl = $("#exam-shuffle");
      startBtn = $("#btn-start-exam");
      startAllBtn = $("#btn-start-all");
      areaEl = $("#exam-area");
      headerSubjectEl = $("#exam-asignatura");
      enunciadoEl = $("#q-enunciado");
      opcionesEl = $("#q-opciones");
      feedbackEl = $("#q-feedback");
      btnResp = $("#btn-answer");
      btnSig = $("#btn-next");
      btnMark = $("#btn-mark");
      progEl = $("#exam-progress");
      timerEl = $("#exam-timer");
      timebarEl = $("#exam-timebar");
      summaryEl = $("#exam-summary");
      sumScoreEl = $("#sum-score");
      sumTotalEl = $("#sum-total");
      sumPctEl = $("#sum-pct");
      sumTimeEl = $("#sum-time");
      sumErrorsEl = $("#sum-errors");
      retryBtn = $("#btn-retry-wrong");
      resetBtn = $("#btn-exam-reset");

      startBtn?.addEventListener("click", () => start(false));
      startAllBtn?.addEventListener("click", () => start(true));
      btnResp?.addEventListener("click", responder);
      btnSig?.addEventListener("click", siguiente);
      btnMark?.addEventListener("click", () => {
        if (!currentQuestion) return;
        if (marked.has(currentQuestion.id)) { marked.delete(currentQuestion.id); Toast.show("Desmarcada", "info"); }
        else { marked.add(currentQuestion.id); Toast.show("Marcada para revisar", "info"); }
        updateFooter();
      });
      retryBtn?.addEventListener("click", reintentarFalladas);
      resetBtn?.addEventListener("click", resetUI);
      if (opcionesEl) {
        on(opcionesEl, "change", "input[name='opt']", (e, input) => { chosen = parseInt(input.value, 10); });
      }

      refreshSelectors();
      resetUI();
    }

    function refreshSelectors() {
      const sel = subjectSel || $("#exam-subject");
      if (!sel) return;
      const db = Store.getDB();
      const asignaturas = Array.from(new Set(db.questions.map(q => q.asignatura).filter(Boolean))).sort();
      const previous = sel.value;
      sel.innerHTML = `<option value="">(Todas)</option>` + asignaturas.map(a => `<option value="${a}">${a}</option>`).join("");
      if (previous && asignaturas.includes(previous)) sel.value = previous;
    }

    function start(useAllSubjects = false) {
      const db = Store.getDB();
      let pool = db.questions;
      if (!pool.length) { Toast.show("No hay preguntas disponibles", "warn"); return; }

      if (useAllSubjects && subjectSel) subjectSel.value = "";
      const asig = subjectSel?.value?.trim() || "";
      const requested = parseInt(numQ?.value || "10", 10) || 10;
      const tminRaw = parseInt(timeInput?.value || "10", 10) || 10;
      const tmin = Math.max(1, tminRaw);
      const shuffleVal = (shuffleEl?.value || "Sí").toLowerCase();
      const doShuffle = shuffleVal.startsWith("s");

      if (asig) pool = pool.filter(q => q.asignatura === asig);
      if (!pool.length) { Toast.show("No hay preguntas para esa asignatura", "warn"); return; }

      const n = clamp(requested, 1, pool.length);

      currentDeck = [...pool];
      if (doShuffle) shuffle(currentDeck);
      currentDeck = currentDeck.slice(0, n);

      currentIndex = 0;
      currentQuestion = null;
      answers = [];
      marked.clear();
      chosen = null;
      examDurationMs = tmin * 60 * 1000;
      endAt = Date.now() + examDurationMs;
      if (timerId) clearInterval(timerId);
      timerId = setInterval(tick, 200);
      timerEl && (timerEl.textContent = fmt(examDurationMs));
      if (timebarEl) timebarEl.style.width = "0%";
      setupForm?.setAttribute("hidden", "hidden");
      areaEl?.removeAttribute("hidden");
      summaryEl?.setAttribute("hidden", "hidden");
      if (headerSubjectEl) headerSubjectEl.textContent = asig || "Todas";
      retryBtn && (retryBtn.disabled = true);
      renderQuestion();
    }

    function tick() {
      const total = Math.max(1, examDurationMs || 1);
      const msLeft = Math.max(0, endAt - Date.now());
      timerEl && (timerEl.textContent = fmt(msLeft));
      if (timebarEl) {
        const consumed = Math.max(0, Math.min(100, 100 - Math.floor((msLeft / total) * 100)));
        timebarEl.style.width = `${consumed}%`;
      }
      if (msLeft === 0) {
        if (timerId) { clearInterval(timerId); timerId = null; }
        finish();
      }
    }

    function renderQuestion() {
      resetFeedback();
      currentQuestion = currentDeck[currentIndex];
      chosen = null;
      if (!currentQuestion) { finish(); return; }
      progEl && (progEl.textContent = `${currentIndex + 1}/${currentDeck.length}`);
      enunciadoEl && (enunciadoEl.textContent = currentQuestion.enunciado || "");

      if (opcionesEl) {
        opcionesEl.innerHTML = "";
      }

      if (currentQuestion.tipo === "mc" || currentQuestion.tipo === "vf") {
        const opts = currentQuestion.tipo === "mc" ? (currentQuestion.opciones || []) : ["Verdadero", "Falso"];
        if (opcionesEl) {
          opcionesEl.innerHTML = opts.map((opt, idx) => `
            <label class="opt">
              <input type="radio" name="opt" value="${idx}" />
              <span>${escapeHtml(opt)}</span>
            </label>
          `).join("");
        }
      } else if (currentQuestion.tipo === "matching") {
        const pairs = currentQuestion.opciones || [];
        const terms = pairs.map(p => p.termino);
        const defs = pairs.map(p => p.definicion);
        const defsShuf = [...defs]; shuffle(defsShuf);
        if (opcionesEl) {
          opcionesEl.innerHTML = terms.map(t => `
            <div class="match-row">
              <span class="term">${escapeHtml(t)}</span>
              <select class="match-sel" data-term="${escapeHtml(t)}" aria-label="Definición para ${escapeHtml(t)}">
                <option value="">— Elegir —</option>
                ${defsShuf.map(d => `<option value="${escapeHtml(d)}">${escapeHtml(d)}</option>`).join("")}
              </select>
            </div>
          `).join("");
        }
      }
      updateFooter();
    }

    function responder() {
      if (!currentQuestion) return;
      let correct = false;
      let userAnswer = null;

      if (currentQuestion.tipo === "mc") {
        if (chosen == null) { Toast.show("Elegí una opción", "warn"); return; }
        userAnswer = [chosen];
        const corr = currentQuestion.respuestas_correctas || [];
        correct = corr.includes(chosen);
      } else if (currentQuestion.tipo === "vf") {
        if (chosen == null) { Toast.show("Elegí Verdadero/Falso", "warn"); return; }
        userAnswer = chosen === 0 ? "V" : "F";
        correct = (currentQuestion.respuestas_correctas === userAnswer);
      } else if (currentQuestion.tipo === "matching") {
        const selects = $$(".match-sel", opcionesEl);
        const pairs = selects.map(sel => ({ termino: sel.getAttribute("data-term"), definicion: sel.value })).filter(p => p.definicion);
        if (pairs.length !== selects.length) { Toast.show("Completá todas las parejas", "warn"); return; }
        userAnswer = pairs;
        // compare sets
        const corr = currentQuestion.respuestas_correctas || [];
        correct = (pairs.length === corr.length) && pairs.every(p => corr.some(c => c.termino===p.termino && c.definicion===p.definicion));
      }

      // Record
      answers[currentIndex] = {
        id: currentQuestion.id,
        tipo: currentQuestion.tipo,
        userAnswer,
        correct,
        justificacion: currentQuestion.justificacion
      };

      // Feedback
      feedbackEl && (feedbackEl.innerHTML = `
        <div class="fb ${correct ? "ok" : "bad"}" role="status" aria-live="polite">
          ${correct ? "✅ Correcto" : "❌ Incorrecto"} — ${escapeHtml(currentQuestion.justificacion||"")}
        </div>
      `);

      // disable inputs
      $$("input[name='opt']", opcionesEl).forEach(i => i.disabled = true);
      $$(".match-sel", opcionesEl).forEach(s => s.disabled = true);

      btnResp && (btnResp.disabled = true);
      btnSig && (btnSig.disabled = false);
    }

    function siguiente() {
      if (currentIndex < currentDeck.length - 1) {
        currentIndex++;
        renderQuestion();
      } else {
        finish();
      }
    }

    function finish() {
      areaEl?.setAttribute("hidden", "hidden");
      summaryEl?.removeAttribute("hidden");
      if (timerId) { clearInterval(timerId); timerId = null; }

      const total = currentDeck.length;
      const corrects = answers.filter(a => a && a.correct).length;
      const percent = total ? Math.round((corrects / total) * 100) : 0;
      const remainingMs = Math.max(0, endAt - Date.now());
      const usedMs = Math.max(0, (examDurationMs || 0) - remainingMs);

      if (sumScoreEl) sumScoreEl.textContent = String(corrects);
      if (sumTotalEl) sumTotalEl.textContent = String(total);
      if (sumPctEl) sumPctEl.textContent = `${percent}%`;
      if (sumTimeEl) sumTimeEl.textContent = `${fmt(usedMs)} (restante ${fmt(remainingMs)})`;

      const wrongs = answers.map((a, i) => ({ idx: i, ans: a })).filter(x => x.ans && !x.ans.correct);
      if (sumErrorsEl) {
        if (wrongs.length) {
          const rows = wrongs.map(({ idx, ans }) => {
            const q = currentDeck[idx];
            return `<tr>
              <td>${idx + 1}</td>
              <td>${escapeHtml(q.enunciado)}</td>
              <td>${formatUserAnswer(ans)}</td>
              <td>${formatCorrectAnswer(q)}</td>
              <td>${escapeHtml(q.justificacion || "—")}</td>
            </tr>`;
          }).join("");
          sumErrorsEl.innerHTML = `
            <div class="table-wrap">
              <table>
                <thead><tr><th>#</th><th>Pregunta</th><th>Tu respuesta</th><th>Correcta</th><th>Justificación</th></tr></thead>
                <tbody>${rows}</tbody>
              </table>
            </div>
          `;
        } else {
          sumErrorsEl.innerHTML = `<p class="success">¡Excelente! No fallaste ninguna.</p>`;
        }
      }
      if (retryBtn) retryBtn.disabled = !wrongs.length;
    }

    function reintentarFalladas() {
      const failedIdxs = answers.map((a, i) => ({ a, i })).filter(x => x.a && !x.a.correct).map(x => x.i);
      if (!failedIdxs.length) { Toast.show("No hay falladas", "info"); return; }
      currentDeck = failedIdxs.map(i => currentDeck[i]);
      currentIndex = 0;
      currentQuestion = null;
      answers = [];
      marked.clear();
      chosen = null;
      examDurationMs = Math.max(1, parseInt(timeInput?.value || "10", 10) || 10) * 60 * 1000;
      endAt = Date.now() + examDurationMs;
      if (timerId) clearInterval(timerId);
      timerId = setInterval(tick, 200);
      timerEl && (timerEl.textContent = fmt(examDurationMs));
      if (timebarEl) timebarEl.style.width = "0%";
      summaryEl?.setAttribute("hidden", "hidden");
      areaEl?.removeAttribute("hidden");
      retryBtn && (retryBtn.disabled = true);
      renderQuestion();
    }

    function formatUserAnswer(ans) {
      if (!ans) return "—";
      if (ans.tipo === "mc") return (ans.userAnswer||[]).map(i => String.fromCharCode(65+i)).join(", ");
      if (ans.tipo === "vf") return ans.userAnswer === "V" ? "Verdadero" : "Falso";
      if (ans.tipo === "matching") return (ans.userAnswer||[]).map(p => `${escapeHtml(p.termino)}⇒${escapeHtml(p.definicion)}`).join(" | ");
      return "—";
    }
    function formatCorrectAnswer(q) {
      if (q.tipo === "mc") return (q.respuestas_correctas||[]).map(i => String.fromCharCode(65+i)).join(", ");
      if (q.tipo === "vf") return q.respuestas_correctas === "V" ? "Verdadero" : "Falso";
      if (q.tipo === "matching") return (q.respuestas_correctas||[]).map(p => `${escapeHtml(p.termino)}⇒${escapeHtml(p.definicion)}`).join(" | ");
      return "—";
    }

    function resetFeedback() {
      if (feedbackEl) { feedbackEl.innerHTML = `<div class="fb" aria-live="polite"></div>`; }
      btnResp && (btnResp.disabled = false);
      btnSig && (btnSig.disabled = true);
    }

    function resetUI() {
      setupForm?.removeAttribute("hidden");
      areaEl?.setAttribute("hidden", "hidden");
      summaryEl?.setAttribute("hidden", "hidden");
      if (timerId) { clearInterval(timerId); timerId = null; }
      currentDeck = [];
      currentIndex = 0;
      currentQuestion = null;
      answers = [];
      marked.clear();
      chosen = null;
      if (timebarEl) timebarEl.style.width = "0%";
      if (timerEl) timerEl.textContent = "00:00";
      if (feedbackEl) feedbackEl.innerHTML = "";
      btnResp && (btnResp.disabled = false);
      btnSig && (btnSig.disabled = true);
      if (btnMark) {
        btnMark.textContent = "Marcar";
        btnMark.setAttribute("aria-pressed", "false");
      }
      if (headerSubjectEl) headerSubjectEl.textContent = "—";
      progEl && (progEl.textContent = "0/0");
      retryBtn && (retryBtn.disabled = true);
      if (sumScoreEl) sumScoreEl.textContent = "0";
      if (sumTotalEl) sumTotalEl.textContent = "0";
      if (sumPctEl) sumPctEl.textContent = "0%";
      if (sumTimeEl) sumTimeEl.textContent = "—";
      if (sumErrorsEl) sumErrorsEl.innerHTML = "";
    }

    function updateFooter() {
      if (!btnMark) return;
      const isMarked = marked.has(currentQuestion?.id);
      btnMark.textContent = isMarked ? "Desmarcar" : "Marcar";
      btnMark.setAttribute("aria-pressed", isMarked ? "true" : "false");
    }

    function shuffle(a) {
      for (let i=a.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[a[i],a[j]]=[a[j],a[i]];}
    }

    function fmt(ms) {
      const s = Math.floor(ms/1000);
      const mm = String(Math.floor(s/60)).padStart(2,"0");
      const ss = String(s%60).padStart(2,"0");
      return `${mm}:${ss}`;
    }

    function escapeHtml(s){return (s||"").replace(/[&<>"']/g, m => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));}

    return { init, refreshSelectors };
  })();

  /****************
   * FLASHCARDS   *
   ****************/
  const Flashcards = (() => {
    let selAsig, inputTags, shuffleEl, startBtn, cardEl, frontEl, backEl, flipBtn, seBtn, noseBtn, metricEl;
    let deck = [], idx = 0, known = new Set(), showingFront = true;

    function init() {
      selAsig = $("#fc-asignatura"); inputTags = $("#fc-tags");
      shuffleEl = $("#fc-shuffle"); startBtn = $("#fc-start");
      cardEl = $("#fc-card"); frontEl = $("#fc-front"); backEl = $("#fc-back");
      flipBtn = $("#fc-flip"); seBtn = $("#fc-se"); noseBtn = $("#fc-nose"); metricEl = $("#fc-metric");

      startBtn?.addEventListener("click", start);
      flipBtn?.addEventListener("click", flip);
      seBtn?.addEventListener("click", () => mark(true));
      noseBtn?.addEventListener("click", () => mark(false));

      // flip on space
      document.addEventListener("keydown", (e) => {
        if (e.code === "Space" && !e.repeat) { e.preventDefault(); flip(); }
      });

      refreshSelectors();
      resetUI();
    }

    function refreshSelectors() {
      const sel = $("#fc-asignatura");
      if (!sel) return;
      const db = Store.getDB();
      const asignaturas = Array.from(new Set(db.flashcards.map(q => q.asignatura))).sort();
      sel.innerHTML = `<option value="">(todas)</option>` + asignaturas.map(a => `<option value="${a}">${a}</option>`).join("");
    }

    function start() {
      const db = Store.getDB();
      const asig = selAsig?.value || "";
      const tags = (inputTags?.value||"").toLowerCase().split("|").map(s=>s.trim()).filter(Boolean);

      deck = db.flashcards.filter(fc => {
        if (asig && fc.asignatura !== asig) return false;
        if (tags.length) {
          const inTags = (fc.etiquetas||[]).map(s=>s.toLowerCase());
          if (!tags.every(t => inTags.includes(t))) return false;
        }
        return true;
      });
      if (!deck.length) { Toast.show("No hay flashcards con esos filtros", "warn"); return; }
      if (shuffleEl?.checked) shuffle(deck);
      idx = 0; known.clear(); showingFront = true;
      $("#fc-setup")?.setAttribute("hidden","hidden");
      $("#fc-play")?.removeAttribute("hidden");
      render();
    }

    function render() {
      const fc = deck[idx];
      frontEl && (frontEl.textContent = fc?.frente || "—");
      backEl && (backEl.textContent = fc?.dorso || "—");
      cardEl && cardEl.setAttribute("data-side", showingFront ? "front" : "back");
      updateMetric();
    }

    function flip() {
      showingFront = !showingFront;
      render();
    }

    function mark(isKnown) {
      const fc = deck[idx];
      if (!fc) return;
      if (isKnown) known.add(fc.id);
      else known.delete(fc.id);
      // next
      if (idx < deck.length - 1) { idx++; showingFront = true; render(); }
      else { Toast.show("¡Fin de la sesión!", "success"); updateMetric(); }
    }

    function updateMetric() {
      const pct = deck.length ? Math.round((known.size/deck.length)*100) : 0;
      metricEl && (metricEl.textContent = `Dominadas: ${known.size}/${deck.length} (${pct}%)`);
    }

    function resetUI() {
      $("#fc-setup")?.removeAttribute("hidden");
      $("#fc-play")?.setAttribute("hidden","hidden");
    }

    function shuffle(a) {
      for (let i=a.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[a[i],a[j]]=[a[j],a[i]];}
    }

    return { init, refreshSelectors };
  })();

  /****************
   * CONFIG/SETUP *
   ****************/
  const Settings = (() => {
    function init() {
      // theme
      const pr = $("#color-primario"), se = $("#color-secundario"), dark = $("#modo-oscuro");
      const prov = $("#storage-provider");
      const exportBtn = $("#btn-backup-export");
      const importBtn = $("#btn-backup-import");
      const importFile = $("#backup-file-input");

      const db = Store.getDB();
      if (pr) pr.value = db.settings.theme.primary || "#4f46e5";
      if (se) se.value = db.settings.theme.secondary || "#06b6d4";
      if (dark) dark.checked = (db.settings.theme.mode === "dark");
      if (prov) prov.value = db.settings.storage || "local";

      pr?.addEventListener("input", async () => {
        await Store.persistSettings({ theme: { primary: pr.value } });
        Theme.apply(Store.getDB().settings);
      });
      se?.addEventListener("input", async () => {
        await Store.persistSettings({ theme: { secondary: se.value } });
        Theme.apply(Store.getDB().settings);
      });
      dark?.addEventListener("change", async () => {
        await Store.persistSettings({ theme: { mode: dark.checked ? "dark" : "light" } });
        Theme.apply(Store.getDB().settings);
      });
      prov?.addEventListener("change", async () => {
        await Store.chooseProvider(prov.value);
      });

      exportBtn?.addEventListener("click", () => {
        const data = Store.getDB();
        const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = "backup_study_spa.json";
        a.click();
        URL.revokeObjectURL(a.href);
      });

      importBtn?.addEventListener("click", async () => {
        if (!importFile?.files?.length) { Toast.show("Elegí un archivo JSON de backup", "warn"); return; }
        try {
          const txt = await importFile.files[0].text();
          const obj = JSON.parse(txt);
          if (!obj || typeof obj !== "object") throw new Error("JSON inválido");
          await Store.setDB(obj);
          Theme.apply(obj.settings);
          Bank.refresh();
          Exam.refreshSelectors();
          Flashcards.refreshSelectors();
          Toast.show("Backup restaurado", "success");
        } catch (err) {
          console.error(err);
          Toast.show("Error al importar backup", "error");
        }
      });
    }
    return { init };
  })();

  /*************
   * Bootstrap *
   *************/
  async function main() {
    await Store.init();
    Router.init();
    Importer.init();
    Bank.init();
    Exam.init();
    Flashcards.init();
    Settings.init();

    // Register SW if available
    if ("serviceWorker" in navigator) {
      try { await navigator.serviceWorker.register("./sw.js"); }
      catch { /* ignore */ }
    }
  }

  // Wait for DOM
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", main);
  else main();

})();