/**
 * popup.js
 *
 * PURPOSE: all popup behaviour - saving general details and occupant profiles in
 * chrome.storage.local, backup/restore with validation, and sending fill /
 * inspect requests to the content script on the active TTD tab.
 * All data stays in this browser; nothing is sent to any server.
 */
(function () {
  'use strict';

  var MAP = window.TTD_AF_FIELDMAP;
  var GENERAL_FIELDS = MAP.fields.filter(function (f) { return f.scope === 'general'; });
  var PROFILE_FIELDS = MAP.fields.filter(function (f) { return f.scope === 'profile'; });

  var STORAGE = { general: 'ttdAccGeneral', profiles: 'ttdAccProfiles', selected: 'ttdAccSelectedProfile' };
  var TTD_HOST = 'ttdevasthanams.ap.gov.in';
  var SCHEMA = 'ttd-accommodation-autofill';
  var MAX_PROFILES = 20;
  var MAX_LEN = 200;

  var state = { general: {}, profiles: [], selectedId: null };
  var editingId = null;      // id of the profile being edited, or null when adding
  var onTtdPage = false;
  var saveTimer = null;

  /* --------------------------------- DOM utils ------------------------------- */

  function $(id) { return document.getElementById(id); }

  /** Create an element. Text is always set via textContent (never innerHTML). */
  function make(tag, className, text) {
    var n = document.createElement(tag);
    if (className) n.className = className;
    if (text !== undefined) n.textContent = text;
    return n;
  }

  function setStatus(message, kind) {
    var s = $('status');
    s.textContent = message;
    s.className = 'status' + (kind ? ' ' + kind : '');
  }

  function newId() {
    return (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : 'p' + Date.now() + Math.random().toString(16).slice(2);
  }

  /* ---------------------------------- Storage -------------------------------- */

  function loadState() {
    return new Promise(function (resolve) {
      chrome.storage.local.get([STORAGE.general, STORAGE.profiles, STORAGE.selected], function (r) {
        state.general = (r[STORAGE.general] && typeof r[STORAGE.general] === 'object') ? r[STORAGE.general] : {};
        state.profiles = Array.isArray(r[STORAGE.profiles]) ? r[STORAGE.profiles] : [];
        state.selectedId = r[STORAGE.selected] || null;
        ensureSelection();
        resolve();
      });
    });
  }

  function saveState() {
    return new Promise(function (resolve, reject) {
      var payload = {};
      payload[STORAGE.general] = state.general;
      payload[STORAGE.profiles] = state.profiles;
      payload[STORAGE.selected] = state.selectedId;
      chrome.storage.local.set(payload, function () {
        if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
        else resolve();
      });
    });
  }

  /** Keep selectedId pointing at a real profile (or null when there are none). */
  function ensureSelection() {
    var exists = state.profiles.some(function (p) { return p.id === state.selectedId; });
    if (!exists) state.selectedId = state.profiles.length ? state.profiles[0].id : null;
  }

  function selectedProfile() {
    return state.profiles.filter(function (p) { return p.id === state.selectedId; })[0] || null;
  }

  /* -------------------------------- Validation ------------------------------- */

  /** Returns an error message, or '' when the value is acceptable. Empty is allowed. */
  function validateValue(def, value) {
    var v = String(value || '').trim();
    if (!v) return '';
    if (v.length > MAX_LEN) return def.label + ' is too long.';
    switch (def.validate) {
      case 'email':
        return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? '' : 'Enter a valid email address.';
      case 'phone':
        var digits = v.replace(/\D/g, '');
        return (/^[+0-9\s-]+$/.test(v) && digits.length >= 7 && digits.length <= 15) ? '' : 'Enter a valid phone number.';
      case 'pincode':
        return /^\d{6}$/.test(v) ? '' : 'Pincode must be 6 digits.';
      case 'age':
        return (/^\d{1,3}$/.test(v) && Number(v) <= 120) ? '' : 'Age must be between 0 and 120.';
      default:
        return '';
    }
  }

  /* ------------------------------ General details ---------------------------- */

  /** Build one labelled input from a field definition. */
  function buildField(def, idPrefix, value) {
    var wrap = make('div', 'field' + (def.colSpan === 2 ? ' span2' : ''));
    var id = idPrefix + '-' + def.key;
    var label = make('label', '', def.label + (def.required ? ' *' : ''));
    label.htmlFor = id;
    var input;
    if (def.ui.type === 'select') {
      input = document.createElement('select');
      def.ui.options.forEach(function (opt) {
        var o = make('option', '', opt || '— Select —');
        o.value = opt;
        input.appendChild(o);
      });
    } else {
      input = document.createElement('input');
      input.type = def.ui.type;
      if (def.ui.placeholder) input.placeholder = def.ui.placeholder;
      if (def.ui.min !== undefined) input.min = def.ui.min;
      if (def.ui.max !== undefined) input.max = def.ui.max;
      if (def.ui.list) {
        var dl = document.createElement('datalist');
        dl.id = id + '-list';
        def.ui.list.forEach(function (item) { var o = document.createElement('option'); o.value = item; dl.appendChild(o); });
        input.setAttribute('list', dl.id);
        wrap.appendChild(dl);
      }
    }
    input.id = id;
    input.name = def.key;
    input.maxLength = MAX_LEN;
    input.autocomplete = def.ui.autocomplete || 'off';
    input.value = value === undefined || value === null ? '' : String(value);
    wrap.insertBefore(label, wrap.firstChild);
    wrap.appendChild(input);
    return wrap;
  }

  function renderGeneral() {
    var form = $('generalForm');
    form.textContent = '';
    GENERAL_FIELDS.forEach(function (def) {
      form.appendChild(buildField(def, 'g', state.general[def.key]));
    });
  }

  function onGeneralInput() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flushGeneral, 400);
  }

  /** Validate the visible general fields and save the valid ones. Returns true if all valid. */
  function flushGeneral() {
    clearTimeout(saveTimer);
    var next = {};
    var allValid = true;
    GENERAL_FIELDS.forEach(function (def) {
      var input = $('g-' + def.key);
      var value = input.value.trim();
      var err = validateValue(def, value);
      input.classList.toggle('invalid', !!err);
      input.title = err;
      if (err) {
        allValid = false;
        next[def.key] = state.general[def.key] || '';   // keep the last good value
      } else {
        next[def.key] = value;
      }
    });
    state.general = next;
    return saveState().then(function () {
      if (allValid) setStatus('General details saved.', 'ok');
      else setStatus('Some general details are invalid and were not saved.', 'warn');
      return allValid;
    }).catch(function (e) {
      setStatus('Could not save: ' + e.message, 'err');
      return false;
    });
  }

  /* ------------------------------ Occupant profiles -------------------------- */

  function renderProfiles() {
    var list = $('profileList');
    list.textContent = '';
    $('emptyProfiles').hidden = state.profiles.length > 0;

    state.profiles.forEach(function (p, index) {
      var li = make('li', p.id === state.selectedId ? 'selected' : '');

      var radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = 'selectedProfile';
      radio.id = 'sel-' + p.id;
      radio.checked = p.id === state.selectedId;
      radio.addEventListener('change', function () {
        state.selectedId = p.id;
        saveState().then(function () { renderProfiles(); setStatus('Profile selected.', 'ok'); });
      });

      var label = make('label');
      label.htmlFor = radio.id;
      label.appendChild(make('span', 'pname', p.fullName || '(no name)'));
      var meta = [p.age ? 'Age ' + p.age : '', p.gender || '', p.idType || ''].filter(Boolean).join(' · ');
      label.appendChild(make('span', 'pmeta', meta || 'No other details'));

      li.appendChild(radio);
      li.appendChild(label);
      li.appendChild(iconButton('▲', 'Move up', index === 0, function () { moveProfile(index, -1); }));
      li.appendChild(iconButton('▼', 'Move down', index === state.profiles.length - 1, function () { moveProfile(index, 1); }));
      li.appendChild(iconButton('✎', 'Edit', false, function () { openEditor(p.id); }));
      li.appendChild(iconButton('✕', 'Delete', false, function () { deleteProfile(p.id); }));
      list.appendChild(li);
    });
    $('fillProfileBtn').disabled = !onTtdPage || !selectedProfile();
  }

  function iconButton(text, title, disabled, handler) {
    var b = make('button', 'icon-btn', text);
    b.type = 'button';
    b.title = title;
    b.setAttribute('aria-label', title);
    b.disabled = disabled;
    b.addEventListener('click', handler);
    return b;
  }

  function moveProfile(index, delta) {
    var target = index + delta;
    if (target < 0 || target >= state.profiles.length) return;
    var tmp = state.profiles[index];
    state.profiles[index] = state.profiles[target];
    state.profiles[target] = tmp;
    saveState().then(renderProfiles);
  }

  function deleteProfile(id) {
    var p = state.profiles.filter(function (x) { return x.id === id; })[0];
    if (!p || !window.confirm('Delete profile "' + (p.fullName || 'unnamed') + '"?')) return;
    state.profiles = state.profiles.filter(function (x) { return x.id !== id; });
    ensureSelection();
    if (editingId === id) closeEditor();
    saveState().then(function () { renderProfiles(); setStatus('Profile deleted.', 'ok'); });
  }

  function openEditor(id) {
    editingId = id || null;
    var existing = id ? state.profiles.filter(function (p) { return p.id === id; })[0] : null;
    if (!id && state.profiles.length >= MAX_PROFILES) {
      setStatus('Maximum of ' + MAX_PROFILES + ' profiles reached.', 'warn');
      return;
    }
    $('editorTitle').textContent = existing ? 'Edit profile' : 'New profile';
    var box = $('profileFields');
    box.textContent = '';
    PROFILE_FIELDS.forEach(function (def) {
      box.appendChild(buildField(def, 'p', existing ? existing[def.key] : ''));
    });
    $('profileEditor').hidden = false;
    $('p-fullName').focus();
  }

  function closeEditor() {
    editingId = null;
    $('profileEditor').hidden = true;
  }

  function onProfileSubmit(ev) {
    ev.preventDefault();
    var values = {};
    var errors = [];
    PROFILE_FIELDS.forEach(function (def) {
      var input = $('p-' + def.key);
      var value = input.value.trim();
      var err = (def.required && !value) ? def.label + ' is required.' : validateValue(def, value);
      input.classList.toggle('invalid', !!err);
      if (err) errors.push(err);
      values[def.key] = value;
    });
    if (errors.length) { setStatus(errors[0], 'warn'); return; }

    if (editingId) {
      state.profiles = state.profiles.map(function (p) {
        return p.id === editingId ? Object.assign({ id: p.id }, values) : p;
      });
    } else {
      var created = Object.assign({ id: newId() }, values);
      state.profiles.push(created);
      state.selectedId = created.id;
    }
    ensureSelection();
    saveState().then(function () {
      closeEditor();
      renderProfiles();
      setStatus('Profile saved.', 'ok');
    }).catch(function (e) { setStatus('Could not save: ' + e.message, 'err'); });
  }

  /* ----------------------------------- Backup -------------------------------- */

  function exportJson() {
    var data = {
      schema: SCHEMA,
      version: 1,
      exportedAt: new Date().toISOString(),
      general: state.general,
      profiles: state.profiles,
      selectedId: state.selectedId
    };
    var blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = 'ttd-accommodation-autofill-backup-' + new Date().toISOString().slice(0, 10) + '.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    setStatus('Backup exported.', 'ok');
  }

  /**
   * Validate and sanitise imported JSON. Returns { data } on success or
   * { errors: [...] }. Unknown keys are dropped; every value must be a string
   * (or number for age) and pass the same checks as the forms.
   */
  function validateImport(text) {
    var parsed;
    try { parsed = JSON.parse(text); } catch (e) { return { errors: ['Not valid JSON.'] }; }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { errors: ['Backup must be a JSON object.'] };
    if (parsed.schema !== SCHEMA) return { errors: ['This is not a backup from this extension.'] };

    var errors = [];
    function cleanFields(source, defs, where) {
      var out = {};
      if (!source || typeof source !== 'object' || Array.isArray(source)) {
        errors.push(where + ' is missing or malformed.');
        return out;
      }
      defs.forEach(function (def) {
        var raw = source[def.key];
        if (raw === undefined || raw === null || raw === '') { out[def.key] = ''; return; }
        if (typeof raw !== 'string' && typeof raw !== 'number') { errors.push(where + ': ' + def.label + ' has the wrong type.'); return; }
        var v = String(raw).trim();
        var err = validateValue(def, v);
        if (err) errors.push(where + ': ' + err);
        out[def.key] = v;
      });
      return out;
    }

    var general = cleanFields(parsed.general, GENERAL_FIELDS, 'General details');
    var profiles = [];
    if (!Array.isArray(parsed.profiles)) {
      errors.push('Profiles list is missing.');
    } else if (parsed.profiles.length > MAX_PROFILES) {
      errors.push('Too many profiles (max ' + MAX_PROFILES + ').');
    } else {
      var seen = {};
      parsed.profiles.forEach(function (raw, i) {
        var where = 'Profile ' + (i + 1);
        var p = cleanFields(raw, PROFILE_FIELDS, where);
        if (!p.fullName) errors.push(where + ': Full name is required.');
        var id = (raw && typeof raw.id === 'string' && /^[\w-]{1,64}$/.test(raw.id) && !seen[raw.id]) ? raw.id : newId();
        seen[id] = true;
        profiles.push(Object.assign({ id: id }, p));
      });
    }
    if (errors.length) return { errors: errors };

    var selectedId = typeof parsed.selectedId === 'string' ? parsed.selectedId : null;
    return { data: { general: general, profiles: profiles, selectedId: selectedId } };
  }

  function applyImport() {
    var text = $('importText').value.trim();
    if (!text) { setStatus('Paste or load a backup first.', 'warn'); return; }
    var result = validateImport(text);
    if (result.errors) {
      setStatus('Import rejected: ' + result.errors.slice(0, 3).join(' '), 'err');
      return;
    }
    if (!window.confirm('Replace ALL saved details and profiles with this backup?')) return;
    state.general = result.data.general;
    state.profiles = result.data.profiles;
    state.selectedId = result.data.selectedId;
    ensureSelection();
    saveState().then(function () {
      renderGeneral();
      renderProfiles();
      closeEditor();
      $('importText').value = '';
      $('importPanel').hidden = true;
      setStatus('Backup imported.', 'ok');
    }).catch(function (e) { setStatus('Could not save: ' + e.message, 'err'); });
  }

  function onImportFile() {
    var file = $('importFile').files[0];
    if (!file) return;
    if (file.size > 1024 * 1024) { setStatus('File too large for a backup.', 'err'); return; }
    var reader = new FileReader();
    reader.onload = function () { $('importText').value = String(reader.result || ''); setStatus('File loaded. Click “Validate & import”.', 'ok'); };
    reader.onerror = function () { setStatus('Could not read the file.', 'err'); };
    reader.readAsText(file);
    $('importFile').value = '';
  }

  /* ------------------------------ Page communication ------------------------- */

  function getActiveTab() {
    return new Promise(function (resolve) {
      chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) { resolve(tabs && tabs[0]); });
    });
  }

  function isTtdUrl(url) {
    try { return new URL(url).hostname === TTD_HOST; } catch (e) { return false; }
  }

  function sendMessage(tabId, message) {
    return new Promise(function (resolve, reject) {
      chrome.tabs.sendMessage(tabId, message, function (response) {
        if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
        else resolve(response);
      });
    });
  }

  /**
   * Send a message to the content script on the active TTD tab. If the script is
   * not present (tab opened before the extension was installed), inject it once
   * and retry.
   */
  function sendToPage(message) {
    return getActiveTab().then(function (tab) {
      if (!tab || !tab.id || !isTtdUrl(tab.url)) {
        throw new Error('Open the TTD accommodation page in the active tab first.');
      }
      return sendMessage(tab.id, message).catch(function () {
        return chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['fieldmap.js', 'content.js'] })
          .then(function () { return sendMessage(tab.id, message); });
      });
    }).then(function (response) {
      if (!response) throw new Error('No response from the page. Reload the TTD tab and try again.');
      if (response.ok === false) throw new Error(response.error || 'The page reported an error.');
      return response;
    });
  }

  function setBusy(busy) {
    ['fillGeneralBtn', 'fillProfileBtn', 'inspectBtn'].forEach(function (id) { $(id).disabled = busy; });
    if (!busy) updateButtons();
  }

  function updateButtons() {
    $('fillGeneralBtn').disabled = !onTtdPage;
    $('fillProfileBtn').disabled = !onTtdPage || !selectedProfile();
    $('inspectBtn').disabled = !onTtdPage;
  }

  function runFill(mode) {
    var prep = mode === 'general' ? flushGeneral() : Promise.resolve(true);
    prep.then(function () {
      var data;
      if (mode === 'general') {
        var hasAny = Object.keys(state.general).some(function (k) { return state.general[k]; });
        if (!hasAny) { setStatus('Save some general details first.', 'warn'); return; }
        data = { general: state.general };
      } else {
        var profile = selectedProfile();
        if (!profile) { setStatus('Add and select a profile first.', 'warn'); return; }
        data = { profile: profile };
      }
      setBusy(true);
      setStatus('Filling…');
      return sendToPage({ type: 'TTDAF_FILL', mode: mode, data: data }).then(function (report) {
        renderFillReport(report, mode);
        var f = report.filled.length, s = report.skipped.length;
        setStatus('Filled ' + f + ' field(s), skipped ' + s + '. Please review the form.', f ? (s ? 'warn' : 'ok') : 'warn');
      });
    }).catch(function (e) {
      setStatus(e.message, 'err');
    }).then(function () { setBusy(false); });
  }

  function runInspect() {
    setBusy(true);
    setStatus('Inspecting…');
    sendToPage({ type: 'TTDAF_DIAGNOSE' }).then(function (res) {
      renderDiagnostics(res);
      setStatus('Detected ' + res.rows.length + ' field(s). Values are not read.', 'ok');
    }).catch(function (e) {
      setStatus(e.message, 'err');
    }).then(function () { setBusy(false); });
  }

  /* --------------------------------- Reporting ------------------------------- */

  function showReport(title) {
    $('reportCard').hidden = false;
    $('reportTitle').textContent = title;
    var body = $('reportBody');
    body.textContent = '';
    return body;
  }

  function renderFillReport(report, mode) {
    var body = showReport(mode === 'general' ? 'General details result' : 'Selected profile result');

    function section(title, cls, items, formatter) {
      if (!items.length) return;
      body.appendChild(make('div', 'rep-title ' + cls, title + ' (' + items.length + ')'));
      var ul = make('ul', 'rep-list');
      items.forEach(function (item) { ul.appendChild(formatter(item)); });
      body.appendChild(ul);
    }

    section('Filled', 'ok', report.filled, function (i) {
      var li = make('li', '', i.label);
      li.appendChild(make('span', 'rep-sub', ' → ' + i.target));
      return li;
    });
    section('Could not fill', 'warn', report.skipped, function (i) {
      var li = make('li', '', i.label);
      li.appendChild(make('span', 'rep-sub', ': ' + i.reason));
      return li;
    });
    report.notes.forEach(function (n) { body.appendChild(make('p', 'hint', n)); });
    body.appendChild(make('p', 'hint', 'Always review every field yourself before continuing.'));
    $('reportCard').scrollIntoView({ block: 'nearest' });
  }

  function renderDiagnostics(res) {
    var body = showReport('Detected fields');
    var ex = res.extras;
    body.appendChild(make('p', 'hint',
      res.rows.length + ' text/select/textarea field(s). Not fillable by this tool: ' +
      ex.radio + ' radio, ' + ex.checkbox + ' checkbox, ' + ex.file + ' file. Iframes on page: ' + ex.iframes + '.'));

    if (!res.rows.length) {
      body.appendChild(make('p', 'hint', 'No fields found. Open the actual form step (the page may load it later) and try again.'));
    }
    res.rows.forEach(function (r) {
      var row = make('div', 'diag-row');
      var head = make('div', 'diag-label', r.label);
      var text = r.status === 'matched' ? 'Matches: ' + r.match
        : r.status === 'ambiguous' ? 'Ambiguous: ' + r.tied.join(' / ')
        : r.status === 'blocked' ? 'Never touched'
        : 'Not matched';
      head.appendChild(make('span', 'badge ' + r.status, text));
      row.appendChild(head);
      var meta = r.tag + (r.tag === 'input' ? '[' + r.type + ']' : '') +
        (r.name ? ' · name=' + r.name : '') + (r.id ? ' · id=' + r.id : '') +
        (r.placeholder ? ' · placeholder=' + r.placeholder : '') +
        (!r.visible ? ' · hidden' : '') + (!r.editable ? ' · read-only/disabled' : '');
      row.appendChild(make('div', 'diag-meta', meta));
      body.appendChild(row);
    });
    $('reportCard').scrollIntoView({ block: 'nearest' });
  }

  /* ------------------------------------ Init --------------------------------- */

  function init() {
    loadState().then(function () {
      renderGeneral();
      renderProfiles();
      return getActiveTab();
    }).then(function (tab) {
      onTtdPage = !!(tab && isTtdUrl(tab.url));
      updateButtons();
      setStatus(onTtdPage ? 'Ready.' : 'Open the TTD accommodation page to enable autofill.', onTtdPage ? '' : 'warn');
    }).catch(function (e) { setStatus('Startup error: ' + e.message, 'err'); });

    $('generalForm').addEventListener('input', onGeneralInput);
    $('addProfileBtn').addEventListener('click', function () { openEditor(null); });
    $('cancelProfileBtn').addEventListener('click', closeEditor);
    $('profileEditor').addEventListener('submit', onProfileSubmit);

    $('exportBtn').addEventListener('click', exportJson);
    $('importToggleBtn').addEventListener('click', function () { $('importPanel').hidden = !$('importPanel').hidden; });
    $('importFileBtn').addEventListener('click', function () { $('importFile').click(); });
    $('importFile').addEventListener('change', onImportFile);
    $('importApplyBtn').addEventListener('click', applyImport);

    $('fillGeneralBtn').addEventListener('click', function () { runFill('general'); });
    $('fillProfileBtn').addEventListener('click', function () { runFill('profile'); });
    $('inspectBtn').addEventListener('click', runInspect);
  }

  document.addEventListener('DOMContentLoaded', init);
})();
