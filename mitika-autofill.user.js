// ==UserScript==
// @name         Mitika Passenger Autofill v3.3
// @namespace    andiamo.mitika
// @version      3.4.1
// @description  Autofill preciso - titular primero, adultos en orden, niños menor→mayor
// @match        https://mitika.travel/secure/passenger-data.xhtml*
// @grant        none
// @updateURL    https://raw.githubusercontent.com/jlucasgarcia/mitikautofill/main/mitika-autofill.user.js
// @downloadURL  https://raw.githubusercontent.com/jlucasgarcia/mitikautofill/main/mitika-autofill.user.js
// ==/UserScript==

(function () {
  'use strict';

  const LS_KEY  = 'mitika_autofill_json_v3';
  const LOG_PFX = '[MitikaFill v3.3]';

  const DOC_TYPE_MAP = {
    'DNI':           'IDENTITY_CARD',
    'IDENTITY_CARD': 'IDENTITY_CARD',
    'PASSPORT':      'PASSPORT',
    'PASAPORTE':     'PASSPORT',
    'NIE':           'NIE',
    'CUIT':          'IDENTITY_CARD',
    'CUIL':          'IDENTITY_CARD',
  };

  const COUNTRY_MAP = {
    'argentina': 'AR', 'ar': 'AR',
    'españa': 'ES', 'spain': 'ES', 'es': 'ES',
    'uruguay': 'UY', 'uy': 'UY',
    'brasil': 'BR', 'brazil': 'BR', 'br': 'BR',
    'chile': 'CL', 'cl': 'CL',
    'paraguay': 'PY', 'py': 'PY',
    'bolivia': 'BO', 'bo': 'BO',
    'peru': 'PE', 'pe': 'PE',
    'colombia': 'CO', 'co': 'CO',
    'mexico': 'MX', 'mx': 'MX',
    'estados unidos': 'US', 'usa': 'US', 'us': 'US',
  };

  /* =====================================================================
     UTILIDADES
  ===================================================================== */
  function log(...args) { console.log(LOG_PFX, ...args); }
  function sleep(ms)    { return new Promise(r => setTimeout(r, ms)); }

  /* Espera a que JSF/PrimeFaces termine el AJAX en curso.
     PrimeFaces expone window.PrimeFaces.ajax.Queue — esperamos hasta que esté vacío. */
  async function waitForAjax(timeoutMs = 2000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      try {
        const pf = window.PrimeFaces;
        if (pf && pf.ajax && pf.ajax.Queue) {
          if (pf.ajax.Queue.isEmpty()) break;
        } else {
          // Sin PrimeFaces detectable, solo esperamos
          break;
        }
      } catch (_) { break; }
      await sleep(50);
    }
    await sleep(80); // buffer extra post-AJAX
  }

  /* Escribe caracter por caracter — necesario para campos con onkeyup/validation en JSF */
  async function typeIntoField(el, val) {
    if (!el || val == null) return false;
    const str = String(val).trim();
    if (!str) return false;

    el.focus();
    el.dispatchEvent(new Event('focus', { bubbles: true }));
    await sleep(20);
    el.value = '';

    for (const char of str) {
      el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: char }));
      el.value += char;
      el.dispatchEvent(new InputEvent('input', { bubbles: true, data: char, inputType: 'insertText' }));
      el.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, cancelable: true, key: char }));
      await sleep(12);
    }

    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.dispatchEvent(new Event('blur',   { bubbles: true }));
    log(`✓ typed [${el.name}] = "${el.value}"`);
    return el.value === str;
  }

  function setInput(el, val) {
    if (!el || val == null) return false;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
    if (setter) setter.call(el, String(val));
    else el.value = String(val);
    ['input','change','blur'].forEach(ev => el.dispatchEvent(new Event(ev, { bubbles: true })));
    return true;
  }

  function setSelect(el, val) {
    if (!el || el.tagName !== 'SELECT') return false;
    const v = String(val).toLowerCase().trim();
    const opt =
      Array.from(el.options).find(o => o.value.toLowerCase() === v) ||
      Array.from(el.options).find(o => o.textContent.trim().toLowerCase() === v) ||
      Array.from(el.options).find(o => o.textContent.trim().toLowerCase().includes(v)) ||
      Array.from(el.options).find(o => o.value.toLowerCase().includes(v));
    if (!opt) { log(`⚠ SELECT sin match "${val}" en [${el.name}]`); return false; }
    el.value = opt.value;
    ['change','blur'].forEach(ev => el.dispatchEvent(new Event(ev, { bubbles: true })));
    log(`✓ SELECT [${el.name}] = "${opt.value}"`);
    return true;
  }

  /* =====================================================================
     HELPERS DE CAMPOS
  ===================================================================== */
  const byName = name => document.querySelector(`[name="${name}"]`);

  function findBirthInput(i) {
    const prefix = `passenger-form:distri:0:person:${i}:passengerData:`;
    return Array.from(document.querySelectorAll('input')).find(el =>
      el.name.startsWith(prefix) && el.name.endsWith(':birth_input')
    ) || null;
  }

  function findExpiryInput(i) {
    return Array.from(document.querySelectorAll('input')).find(el =>
      el.name.startsWith(`passenger-form:distri:0:person:${i}:`) &&
      el.name.endsWith(':expirationdate_input')
    ) || null;
  }

  /* =====================================================================
     NORMALIZACIÓN
  ===================================================================== */
  function normalizeDate(s) {
    if (!s) return null;
    s = String(s).trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
      const [y, m, d] = s.split('-');
      return `${d.padStart(2,'0')}/${m.padStart(2,'0')}/${y}`;
    }
    if (/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(s)) {
      const [d, m, y] = s.split('/');
      return `${d.padStart(2,'0')}/${m.padStart(2,'0')}/${y}`;
    }
    return s;
  }

  function resolveDocType(val) {
    if (!val) return null;
    return DOC_TYPE_MAP[String(val).toUpperCase().trim()] || val;
  }

  function resolveCountry(val) {
    if (!val) return null;
    return COUNTRY_MAP[String(val).toLowerCase().trim()] || val;
  }

  /* =====================================================================
     CALCULAR EDAD A PARTIR DE FECHA DE NACIMIENTO
     Acepta: DD/MM/YYYY o YYYY-MM-DD
  ===================================================================== */
  function calcAge(birthDateStr) {
    if (!birthDateStr) return null;
    const s = String(birthDateStr).trim();
    let day, month, year;

    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
      [year, month, day] = s.split('-').map(Number);
    } else if (/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(s)) {
      [day, month, year] = s.split('/').map(Number);
    } else {
      return null;
    }

    const today = new Date();
    let age = today.getFullYear() - year;
    const m = today.getMonth() + 1 - month;
    if (m < 0 || (m === 0 && today.getDate() < day)) age--;
    return age;
  }

  function isAdult(p) {
    // Si se especifica explícitamente, respetar
    if (p.isAdult !== undefined) return Boolean(p.isAdult);
    if (p.type) {
      const t = String(p.type).toLowerCase();
      if (t === 'adult' || t === 'adulto') return true;
      if (t === 'child' || t === 'niño' || t === 'nino') return false;
    }
    // Calcular por edad
    const age = calcAge(p.birthDate);
    if (age === null) return true; // por defecto adulto si no hay fecha
    return age >= 18;
  }

  /* =====================================================================
     LLENADO DE UN PASAJERO

     PROBLEMA IDENTIFICADO:
     El SELECT documentType dispara un AJAX en JSF que re-renderiza el campo
     documentNumber, borrando cualquier valor previo. La solución es:
     1. Setear el SELECT sin disparar change (para evitar el AJAX)
     2. Luego escribir documentNumber
     3. Luego disparar el change del SELECT

     Si eso no funciona, estrategia alternativa:
     - Escribir documentNumber DESPUÉS de disparar el SELECT y esperar el AJAX
  ===================================================================== */
  async function fillPassenger(p, i) {
    const base   = `passenger-form:distri:0:person:${i}:passengerData:`;
    const filled = [], failed = [], skipped = [];
    const adult  = isAdult(p);
    log(`Pax ${i+1} — tipo: ${adult ? 'ADULTO' : 'NIÑO'} — edad: ${calcAge(p.birthDate)}`);

    async function track(key, fn, skipIfNull = false) {
      try {
        const result = await Promise.resolve(fn());
        if (result === null && skipIfNull) { skipped.push(key); return; }
        result ? filled.push(key) : failed.push(key);
      } catch(e) { failed.push(key); log(`✗ Error ${key}[${i}]:`, e); }
    }

    /* ---- ESTRATEGIA: setear SELECT sin disparar AJAX primero ---- */
    const docTypeSel = byName(base + 'documentType');
    if (docTypeSel && p.documentType) {
      const resolvedType = resolveDocType(p.documentType);
      const opt =
        Array.from(docTypeSel.options).find(o => o.value.toLowerCase() === resolvedType.toLowerCase()) ||
        Array.from(docTypeSel.options).find(o => o.value.toLowerCase().includes(resolvedType.toLowerCase()));
      if (opt) {
        docTypeSel.value = opt.value;
        // NO dispara change todavía — evitar el AJAX que borra documentNumber
        log(`✓ SELECT documentType seteado (sin AJAX) = "${opt.value}"`);
        filled.push('documentType');
      } else {
        log(`⚠ documentType sin match: "${resolvedType}"`);
        failed.push('documentType');
      }
    } else if (!p.documentType) {
      skipped.push('documentType');
    }

    // country solo en Pax 0
    if (i === 0 && p.country) {
      await track('country', () => setSelect(byName(base + 'country'), resolveCountry(p.country)));
      await sleep(150);
    }

    /* ---- Campos de texto simples ---- */
    await track('nombre',    () => setInput(byName(base + 'nombre'),    p.nombre));
    await track('Apellidos', () => setInput(byName(base + 'Apellidos'), p.apellidos));
    await sleep(50);

    /* ---- documentNumber (caracter por caracter) ---- */
    if (p.documentNumber) {
      await track('documentNumber', async () => {
        const el = byName(base + 'documentNumber');
        if (!el) return false;
        const ok = await typeIntoField(el, String(p.documentNumber));
        if (!ok) {
          log(`⚠ Reintentando documentNumber[${i}]…`);
          await sleep(150);
          return await typeIntoField(el, String(p.documentNumber));
        }
        return ok;
      });
    } else {
      skipped.push('documentNumber');
    }

    /* ---- Ahora sí disparar el change del SELECT (DESPUÉS de escribir documentNumber) ---- */
    if (docTypeSel && p.documentType) {
      ['change','blur'].forEach(ev => docTypeSel.dispatchEvent(new Event(ev, { bubbles: true })));
      // Esperar AJAX de JSF
      await waitForAjax(1500);
      log(`↻ AJAX post-documentType esperado`);

      /* Verificar que documentNumber sigue ahí — si el AJAX lo borró, reescribir */
      if (p.documentNumber) {
        const el = byName(base + 'documentNumber');
        if (el && el.value !== String(p.documentNumber)) {
          log(`⚠ AJAX borró documentNumber[${i}], reescribiendo…`);
          const idx = filled.indexOf('documentNumber');
          if (idx > -1) filled.splice(idx, 1);
          const ok = await typeIntoField(el, String(p.documentNumber));
          ok ? filled.push('documentNumber') : failed.push('documentNumber');
        }
      }
    }

    /* ---- birthDate ---- */
    if (p.birthDate) {
      await track('birthDate', async () => {
        const el = findBirthInput(i);
        if (!el) return false;
        return await typeIntoField(el, normalizeDate(p.birthDate));
      });
    } else {
      skipped.push('birthDate');
    }

    /* ---- passportExpiry (solo si es pasaporte) ---- */
    if (p.passportExpiry) {
      const expiryEl = findExpiryInput(i);
      if (expiryEl) {
        await track('passportExpiry', () => typeIntoField(expiryEl, normalizeDate(p.passportExpiry)));
      } else {
        skipped.push('passportExpiry (campo no visible)');
      }
    }

    /* ---- Email y teléfono solo Pax 0 ---- */
    if (i === 0) {
      if (p.email) await track('Email', () => setInput(byName(base + 'Email'), p.email));
      if (p.phone) await track('phone', () => typeIntoField(byName(base + 'phone'), p.phone));
    }

    log(`Pax ${i+1} → ✅[${filled}] ❌[${failed}] ⏭[${skipped}]`);
    return { passenger: i + 1, type: adult ? 'adulto' : 'niño', age: calcAge(p.birthDate), filled, failed, skipped };
  }

  /* =====================================================================
     ORDENAMIENTO: adultos primero (mayor a menor edad), luego niños (menor a mayor edad)
     Pax 0 siempre queda como adulto contacto principal.
  ===================================================================== */
  function sortPassengers(passengers) {
    if (!passengers.length) return passengers;

    // El primero del JSON es siempre el TITULAR — no se mueve
    const [titular, ...rest] = passengers;

    // Del resto: separar adultos y niños manteniendo orden original de adultos
    const adults   = rest.filter(p =>  isAdult(p));  // orden original
    const children = rest.filter(p => !isAdult(p));

    // Niños: menor a mayor (edad asc)
    children.sort((a, b) => (calcAge(a.birthDate) ?? 0) - (calcAge(b.birthDate) ?? 0));

    const sorted = [titular, ...adults, ...children];
    log(`Orden final:`, sorted.map((p,i) =>
      `[${i}] ${p.nombre} ${p.apellidos} (${i===0?'TIT':isAdult(p)?'adulto':'niño'} ${calcAge(p.birthDate)}a)`
    ));
    return sorted;
  }

  /* =====================================================================
     MOTOR PRINCIPAL
  ===================================================================== */
  async function runAutofill(txt, onProgress, onDone) {
    let data;
    try   { data = JSON.parse(txt); }
    catch (e) { onDone(null, `JSON inválido: ${e.message}`); return; }

    if (!Array.isArray(data.passengers)) {
      onDone(null, 'Falta la clave "passengers": [ ... ]');
      return;
    }

    const errors = data.passengers.flatMap((p, i) =>
      ['nombre','apellidos'].filter(k => !p[k]).map(k => `Pax ${i+1}: falta "${k}"`)
    );
    if (errors.length) { onDone(null, errors.join('\n')); return; }

    // Ordenar antes de llenar
    data.passengers = sortPassengers(data.passengers);

    log(`Iniciando — ${data.passengers.length} pasajero(s)`);
    const summary = [];

    for (let i = 0; i < data.passengers.length; i++) {
      if (onProgress) onProgress(i, data.passengers.length);
      const report = await fillPassenger(data.passengers[i], i);
      summary.push(report);
      await sleep(200);
    }

    onDone(summary, null);
  }

  /* =====================================================================
     UI
  ===================================================================== */
  function buildUI() {
    injectStyles();

    const fab = document.createElement('button');
    fab.id = 'mf_fab'; fab.type = 'button'; fab.textContent = '✈ Autofill';
    document.body.appendChild(fab);
    fab.onclick = () => panel.classList.toggle('mf_open');

    const panel = document.createElement('div');
    panel.id = 'mf_panel';
    panel.innerHTML = `
      <div class="mf_header">
        <span>✈ Mitika Autofill v3.4</span>
        <div style="display:flex;gap:6px">
          <button id="mf_paste" class="mf_btn mf_blue">📋 Pegar</button>
          <button id="mf_close" class="mf_btn mf_gray">✕</button>
        </div>
      </div>
      <div class="mf_section">
        <small class="mf_hint">
          <b>Campos:</b> <code>nombre</code>, <code>apellidos</code>,
          <code>documentType</code> (<code>DNI</code>/<code>PASSPORT</code>/<code>NIE</code>),
          <code>documentNumber</code>, <code>birthDate</code> (DD/MM/YYYY)<br>
          <b>Solo Pax 0:</b> <code>country</code>, <code>email</code>, <code>phone</code><br>
          <b>Orden:</b> el 1er pasajero del JSON es el <b>titular</b>, luego acompañantes adultos (orden original), luego niños (menor→mayor edad)<br>
        <textarea id="mf_json" placeholder='{"passengers":[{"nombre":"Juan Lucas","apellidos":"Garcia","documentType":"DNI","documentNumber":"20306619404","country":"AR","birthDate":"15/04/1985","email":"jl@email.com"}]}'></textarea>
      </div>
      <div id="mf_preview" class="mf_section mf_hidden"></div>
      <div class="mf_section">
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          <button id="mf_fill"        class="mf_btn mf_green">▶ Autofill</button>
          <button id="mf_preview_btn" class="mf_btn mf_blue">👁 Preview</button>
          <button id="mf_save"        class="mf_btn mf_blue">💾 Guardar</button>
          <button id="mf_clear"       class="mf_btn mf_red">🗑 Borrar</button>
        </div>
      </div>
      <div id="mf_status" class="mf_section mf_hidden"></div>
      <div class="mf_footer">
        <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>M</kbd> Autofill rápido &nbsp;|&nbsp;
        <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>P</kbd> Pegar
      </div>
    `;
    document.body.appendChild(panel);

    const area    = document.getElementById('mf_json');
    const status  = document.getElementById('mf_status');
    const preview = document.getElementById('mf_preview');

    const stored = localStorage.getItem(LS_KEY);
    if (stored) area.value = stored;

    document.getElementById('mf_close').onclick       = () => panel.classList.remove('mf_open');
    document.getElementById('mf_save').onclick        = () => { localStorage.setItem(LS_KEY, area.value.trim()); toast('💾 Guardado'); };
    document.getElementById('mf_clear').onclick       = () => { area.value=''; localStorage.removeItem(LS_KEY); clearStatus(); toast('🗑 Borrado'); };
    document.getElementById('mf_preview_btn').onclick = () => showPreview(area.value.trim());

    document.getElementById('mf_paste').onclick = async () => {
      try { area.value = await navigator.clipboard.readText(); toast('📋 Pegado'); }
      catch { toast('⚠ Permiso denegado — usá Ctrl+V', false); }
    };

    document.getElementById('mf_fill').onclick = () => {
      const txt = area.value.trim() || localStorage.getItem(LS_KEY) || '';
      if (!txt) { toast('⚠ Ingresá un JSON primero', false); return; }
      startFill(txt);
    };

    document.addEventListener('keydown', e => {
      if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'm') {
        const txt = area.value.trim() || localStorage.getItem(LS_KEY) || '';
        txt ? startFill(txt) : toast('⚠ No hay JSON cargado', false);
      }
      if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'p') {
        document.getElementById('mf_paste').click();
      }
    });

    function startFill(txt) {
      setStatus('⏳ Procesando…', 'info');
      runAutofill(
        txt,
        (i, total) => setStatus(`⏳ Llenando pasajero ${i+1} de ${total}…`, 'info'),
        (summary, err) => {
          if (err) { setStatus(`❌ ${err}`, 'error'); toast(err, false); return; }
          const totalFilled = summary.reduce((a,s) => a + s.filled.length, 0);
          const totalFailed = summary.reduce((a,s) => a + s.failed.length, 0);
          setStatus(renderSummary(summary), 'result');
          toast(
            totalFailed ? `⚠ ${totalFilled} OK · ${totalFailed} fallaron` : `✅ ${totalFilled} campos completados`,
            totalFailed === 0
          );
        }
      );
    }

    function setStatus(html, type) {
      status.innerHTML = html;
      status.className = `mf_section mf_status_${type}`;
    }
    function clearStatus() { status.className = 'mf_section mf_hidden'; }

    function showPreview(txt) {
      if (!txt) { preview.classList.add('mf_hidden'); return; }
      try {
        const data = JSON.parse(txt);
        if (!Array.isArray(data.passengers)) throw new Error('Falta "passengers"');
        preview.innerHTML = data.passengers.map((p, i) => {
          const age   = calcAge(p.birthDate);
          const adult = isAdult(p);
          const badge = i === 0
            ? `<span class="mf_badge mf_badge_tit">titular${age ? ` ${age}a` : ''}</span>`
            : adult
              ? `<span class="mf_badge mf_badge_adult">adulto${age ? ` ${age}a` : ''}</span>`
              : `<span class="mf_badge mf_badge_child">niño${age ? ` ${age}a` : ''}</span>`;
          return `
            <div class="mf_pax">
              ${badge} <strong>${p.nombre||'?'} ${p.apellidos||'?'}</strong>
              ${p.documentNumber ? `<br><small>${p.documentType||'DOC'}: ${p.documentNumber}</small>` : ''}
              ${p.birthDate ? `<small> · Nac: ${p.birthDate}</small>` : ''}
              ${p.email ? `<br><small>📧 ${p.email}</small>` : ''}
            </div>`;
        }).join('');
        preview.classList.remove('mf_hidden');
      } catch(e) {
        preview.innerHTML = `<span class="mf_err">❌ ${e.message}</span>`;
        preview.classList.remove('mf_hidden');
      }
    }
  }

  function renderSummary(summary) {
    return summary.map(s => {
      const badge = s.passenger === 1
        ? `<span class="mf_badge mf_badge_tit">titular${s.age ? ` ${s.age}a` : ''}</span>`
        : s.type === 'adulto'
          ? `<span class="mf_badge mf_badge_adult">adulto${s.age ? ` ${s.age}a` : ''}</span>`
          : `<span class="mf_badge mf_badge_child">niño${s.age ? ` ${s.age}a` : ''}</span>`;
      return `
        <div class="mf_pax">
          ${badge} <strong>Pax ${s.passenger}</strong>
          ${s.filled.length  ? `<br>✅ ${s.filled.join(', ')}` : ''}
          ${s.failed.length  ? `<br>❌ <b>${s.failed.join(', ')}</b>` : ''}
          ${s.skipped.length ? `<br>⏭ ${s.skipped.join(', ')}` : ''}
        </div>`;
    }).join('');
  }

  /* =====================================================================
     TOAST
  ===================================================================== */
  function toast(msg, ok = true) {
    let t = document.getElementById('mf_toast');
    if (!t) { t = document.createElement('div'); t.id='mf_toast'; document.body.appendChild(t); }
    t.className = ok ? 'mf_toast_ok' : 'mf_toast_err';
    t.textContent = msg;
    t.style.opacity = '1';
    clearTimeout(t._tm);
    t._tm = setTimeout(() => t.style.opacity = '0', 3200);
  }

  /* =====================================================================
     ESTILOS
  ===================================================================== */
  function injectStyles() {
    const css = `
      #mf_fab {
        position:fixed; right:20px; bottom:20px; z-index:2147483646;
        padding:11px 18px; background:#059669; color:#fff; border:none;
        border-radius:999px; cursor:pointer; font-size:13px; font-weight:700;
        box-shadow:0 6px 20px rgba(0,0,0,.25); transition:transform .15s;
      }
      #mf_fab:hover { transform:scale(1.06); background:#047857; }

      #mf_panel {
        position:fixed; left:20px; top:80px; width:380px;
        background:#fff; border:1px solid #e5e7eb; border-radius:12px;
        box-shadow:0 16px 48px rgba(0,0,0,.18); z-index:2147483645;
        font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;
        font-size:12px; overflow:hidden;
        max-height:0; opacity:0; pointer-events:none;
        transition:max-height .3s ease, opacity .25s ease;
      }
      #mf_panel.mf_open { max-height:92vh; opacity:1; pointer-events:all; overflow-y:auto; }

      .mf_header {
        display:flex; align-items:center; justify-content:space-between;
        padding:10px 12px; background:#059669; color:#fff;
        font-size:13px; font-weight:700; position:sticky; top:0; z-index:1;
      }
      .mf_section { padding:8px 12px; border-top:1px solid #f3f4f6; }
      .mf_hidden  { display:none !important; }
      .mf_hint    { color:#6b7280; line-height:1.7; display:block; margin-bottom:4px; }
      .mf_hint code { background:#f3f4f6; padding:1px 4px; border-radius:4px; font-size:10px; }

      #mf_json {
        width:100%; height:110px; box-sizing:border-box;
        border:1px solid #d1d5db; border-radius:6px; padding:6px;
        font-family:monospace; font-size:11px; resize:vertical; margin-top:4px;
      }
      #mf_json:focus { outline:2px solid #059669; border-color:transparent; }

      .mf_btn { padding:7px 10px; border:none; border-radius:7px; cursor:pointer; font-size:11px; font-weight:600; transition:opacity .15s; }
      .mf_btn:hover { opacity:.85; }
      .mf_green { background:#059669; color:#fff; }
      .mf_blue  { background:#2563EB; color:#fff; }
      .mf_red   { background:#DC2626; color:#fff; }
      .mf_gray  { background:#e5e7eb; color:#374151; }

      .mf_pax { padding:5px 0; border-bottom:1px solid #f3f4f6; line-height:1.6; }
      .mf_pax:last-child { border-bottom:none; }
      .mf_err { color:#DC2626; }

      .mf_badge {
        display:inline-block; padding:1px 6px; border-radius:999px;
        font-size:10px; font-weight:700; margin-right:4px;
      }
      .mf_badge_tit   { background:#f3e8ff; color:#7e22ce; }
      .mf_badge_adult { background:#dbeafe; color:#1d4ed8; }
      .mf_badge_child { background:#fef9c3; color:#854d0e; }

      .mf_status_info   { background:#eff6ff; }
      .mf_status_error  { background:#fef2f2; color:#991b1b; }
      .mf_status_result { background:#f0fdf4; }

      .mf_footer {
        padding:6px 12px; background:#f9fafb; color:#9ca3af;
        font-size:11px; border-top:1px solid #e5e7eb;
      }
      .mf_footer kbd { background:#e5e7eb; border-radius:3px; padding:1px 4px; font-size:10px; font-family:monospace; }

      #mf_toast {
        position:fixed; left:16px; bottom:20px; z-index:2147483647;
        padding:10px 16px; border-radius:8px; font-size:12px; font-weight:500;
        box-shadow:0 6px 20px rgba(0,0,0,.2); opacity:0; transition:opacity .25s; max-width:320px;
      }
      .mf_toast_ok  { background:#111827; color:#fff; }
      .mf_toast_err { background:#991B1B; color:#fff; }
    `;
    const s = document.createElement('style');
    s.textContent = css;
    document.head.appendChild(s);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', buildUI);
  else buildUI();

})();
