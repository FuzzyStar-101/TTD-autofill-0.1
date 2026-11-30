/**
 * content.js
 *
 * PURPOSE: runs inside the TTD page. It does nothing until the popup sends a
 * message. It can only (1) fill text/select/textarea fields and custom dropdowns
 * it identifies confidently, and (2) list detected fields for diagnostics.
 *
 * For custom dropdowns it opens the list and clicks the matching option - the
 * same thing you would do by hand. It never clicks buttons, never submits,
 * never reads saved data on its own, never makes network requests, and never
 * sends field values anywhere.
 */
(function () {
  'use strict';

  // Guard: the popup may re-inject this file; only one listener must exist.
  if (window.__ttdAccAutofillLoaded) return;
  window.__ttdAccAutofillLoaded = true;

  var MAP = window.TTD_AF_FIELDMAP;
  if (!MAP) return;

  var ALL_RULES = MAP.fields.concat(MAP.derived);

  // Elements this extension has already filled (prevents duplicate filling).
  var filledElements = new WeakSet();

  // Input types the extension never touches. Dates, files, checkboxes, radios,
  // buttons and passwords are deliberately out of scope.
  var SKIP_INPUT_TYPES = new Set([
    'hidden', 'submit', 'button', 'reset', 'image', 'checkbox', 'radio', 'file',
    'password', 'range', 'color', 'date', 'datetime-local', 'time', 'month', 'week', 'search'
  ]);

  // Real, user-visible form controls (used to count controls inside a container).
  var CONTROL_SELECTOR = 'input:not([type="hidden"]), select, textarea, [role="combobox"]';

  // Non-<input> elements that usually act as a custom dropdown trigger.
  var CUSTOM_TRIGGER_SELECTOR = [
    '[role="combobox"]', '[aria-haspopup="listbox"]', '[class*="MuiSelect-select"]',
    '[class*="dropdown" i]', '[class*="custom-select" i]', '[class*="select__control" i]'
  ].join(', ');

  // Elements that usually are the clickable items of an opened custom dropdown.
  var OPTION_SELECTOR = [
    '[role="option"]', '[role="listbox"] li', '[role="menu"] li', '[role="menuitem"]',
    'ul[class*="dropdown" i] li', '[class*="dropdown_scroll" i] li',
    '[class*="dropdown_scroll" i] > div', '[class*="dropdown_scroll" i] > span',
    '[class*="select__option" i]', '[class*="MuiMenuItem" i]'
  ].join(', ');

  /* ------------------------------ Text helpers ----------------------------- */

  /** Lowercase, split camelCase, keep only letters/digits separated by single spaces. */
  function normalize(text) {
    return String(text || '')
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
  }

  /** normalize() plus spelling variants that differ between the site and a user's notes. */
  function canon(text) {
    return normalize(text)
      .replace(/\baadhar\b/g, 'aadhaar')
      .replace(/\blicen[cs]e\b/g, 'license');
  }

  function cleanText(text) {
    return String(text || '').replace(/\s+/g, ' ').trim();
  }

  function escapeRegExp(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function sleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  /** Text of a <label>, excluding any controls nested inside it. */
  function labelText(label) {
    var clone = label.cloneNode(true);
    clone.querySelectorAll('input, select, textarea, option').forEach(function (n) { n.remove(); });
    return clone.textContent;
  }

  /* ----------------------------- Element helpers --------------------------- */

  function isVisible(el) {
    if (!el.getClientRects().length) return false;
    var style = window.getComputedStyle(el);
    return style.visibility !== 'hidden' && style.display !== 'none';
  }

  function isEditable(el) {
    return !el.disabled && !el.readOnly && el.getAttribute('aria-disabled') !== 'true';
  }

  /** Native <select> and custom dropdowns are both "select" kind for rule matching. */
  function elementKind(a) {
    return (a.el.tagName === 'SELECT' || a.custom) ? 'select' : 'input';
  }

  /** A "Select..." style option does not count as a chosen value. */
  function isPlaceholderOption(opt) {
    return !opt.value || /^(select|choose|please|--|-)/i.test(opt.text.trim());
  }

  /** An <input> that is really the search box of a custom dropdown (e.g. react-select). */
  function isComboboxInput(el) {
    return el.tagName === 'INPUT' && (
      el.getAttribute('role') === 'combobox' ||
      el.getAttribute('aria-haspopup') === 'listbox' ||
      el.getAttribute('aria-autocomplete') === 'list');
  }

  function controlCount(container) {
    return Array.prototype.filter.call(container.querySelectorAll(CONTROL_SELECTOR), function (c) {
      return c.getAttribute('aria-hidden') !== 'true';
    }).length;
  }

  /** Text currently displayed by a custom dropdown (its chosen value or placeholder). */
  function customDisplayText(el) {
    var box = el;
    if (el.tagName === 'INPUT') box = el.closest('[class*="control" i]') || el.parentElement || el;
    return cleanText(box.textContent);
  }

  /** Is a normal control or custom dropdown still unfilled? `rule` is used for custom ones. */
  function isEmpty(a, rule) {
    var el = a.el;
    if (a.custom) {
      var t = normalize(customDisplayText(el));
      return !t || /^(select|choose|please)\b/.test(t) || testRule(rule, t) || t === normalize(a.label);
    }
    if (el.tagName === 'SELECT') {
      return el.selectedIndex < 0 || isPlaceholderOption(el.options[el.selectedIndex]);
    }
    return !String(el.value || '').trim();
  }

  /* ---------------------------- Label discovery ---------------------------- */

  /**
   * "Strong" label sources: text that is explicitly attached to the control.
   * Each source is returned as its own normalised string so a pattern can never
   * match across two unrelated sources.
   */
  function strongParts(el, custom) {
    var parts = [];
    function push(t) { var n = normalize(t); if (n) parts.push(n); }

    push(el.getAttribute('aria-label'));
    var labelledBy = el.getAttribute('aria-labelledby');
    if (labelledBy) {
      labelledBy.split(/\s+/).forEach(function (id) {
        var node = document.getElementById(id);
        if (node) push(node.textContent);
      });
    }
    if (el.labels) Array.prototype.forEach.call(el.labels, function (l) { push(labelText(l)); });
    push(el.getAttribute('placeholder'));
    push(el.getAttribute('title'));
    push(el.getAttribute('name'));
    push(el.id);
    if (el.tagName === 'SELECT' && el.options.length && isPlaceholderOption(el.options[0])) {
      push(el.options[0].text);
    }
    if (custom) {
      var shown = customDisplayText(el);
      if (shown.length <= 60) push(shown);   // placeholder text such as "Gender *"
    }
    return parts;
  }

  /**
   * "Weak" label source: short text that sits next to the control. Checked at the
   * control and its first three ancestors: a previous sibling (skipped if it holds
   * other controls), or a <label> child of the parent when the parent holds only
   * this one control (covers floating labels placed after the input).
   */
  function nearText(el) {
    var cur = el;
    for (var depth = 0; depth < 3 && cur && cur !== document.body; depth++) {
      var prev = cur.previousElementSibling;
      if (prev &&
          !/^(INPUT|SELECT|TEXTAREA|BUTTON)$/.test(prev.tagName) &&
          !prev.querySelector(CONTROL_SELECTOR)) {
        var t = cleanText(prev.textContent);
        if (t.length > 0 && t.length <= 60) return t;
      }
      var parent = cur.parentElement;
      if (parent && parent !== document.body && controlCount(parent) <= 1) {
        var lab = Array.prototype.filter.call(parent.children, function (c) {
          return c !== cur && c.tagName === 'LABEL';
        })[0];
        if (lab) {
          var lt = cleanText(labelText(lab));
          if (lt.length > 0 && lt.length <= 60) return lt;
        }
      }
      cur = parent;
    }
    return '';
  }

  /** Human-readable label for reports (raw, not normalised). */
  function describe(el, custom) {
    var t = '';
    if (el.labels && el.labels.length) t = labelText(el.labels[0]);
    t = t || el.getAttribute('aria-label') || el.getAttribute('placeholder') || '';
    if (!t && el.tagName === 'SELECT' && el.options.length && isPlaceholderOption(el.options[0])) {
      t = el.options[0].text;
    }
    t = t || nearText(el) || (custom ? customDisplayText(el) : '') || el.getAttribute('name') || el.id || '(unlabelled)';
    return cleanText(t).slice(0, 60);
  }

  /* ------------------------------- Matching -------------------------------- */

  function testRule(rule, text) {
    var hit = rule.include.some(function (r) { return r.test(text); });
    if (!hit) return false;
    return !(rule.exclude || []).some(function (r) { return r.test(text); });
  }

  /**
   * Work out what a control is. Status values:
   *   matched   - exactly one best rule (a.key says which)
   *   ambiguous - two or more rules tie, so the control is left alone
   *   blocked   - on the never-touch list (CAPTCHA, OTP, payment, dates, ...)
   *   unmatched - no rule matches
   */
  function analyse(item) {
    var el = item.el;
    var custom = item.custom;
    var tag = el.tagName.toLowerCase();
    var type = custom ? 'custom dropdown' : (tag === 'input' ? (el.getAttribute('type') || 'text').toLowerCase() : tag);
    var strong = strongParts(el, custom);
    var nearRaw = nearText(el);
    var near = normalize(nearRaw);

    var result = {
      el: el, tag: tag, type: type, custom: custom, label: describe(el, custom),
      visible: isVisible(el), editable: isEditable(el),
      status: 'unmatched', key: null, tied: [], weak: false
    };

    if (MAP.blocklist.test(strong.concat(near).join(' | '))) {
      result.status = 'blocked';
      return result;
    }

    var scores = [];
    ALL_RULES.forEach(function (rule) {
      if (rule.types && rule.types.indexOf(elementKind(result)) === -1) return;
      var s = strong.some(function (p) { return testRule(rule, p); }) ? 3 : 0;
      var n = near && testRule(rule, near) ? 1 : 0;
      if (s + n > 0) scores.push({ key: rule.key, score: s + n });
    });
    if (!scores.length) return result;

    scores.sort(function (a, b) { return b.score - a.score; });
    var top = scores[0];
    var tied = scores.filter(function (s) { return s.score === top.score; });

    // Weak (nearby-text only) matches are accepted only if nothing else competes.
    if (tied.length > 1 || (top.score === 1 && scores.length > 1)) {
      result.status = 'ambiguous';
      result.tied = scores.map(function (s) { return s.key; });
      return result;
    }
    result.status = 'matched';
    result.key = top.key;
    result.weak = top.score === 1;
    return result;
  }

  /**
   * Collect everything fillable currently in the page (so dynamically rendered
   * forms work): normal inputs/selects/textareas plus custom dropdown triggers.
   */
  function scan() {
    var items = [];
    Array.prototype.forEach.call(document.querySelectorAll('input, select, textarea'), function (el) {
      if (el.tagName === 'INPUT') {
        if (SKIP_INPUT_TYPES.has((el.getAttribute('type') || 'text').toLowerCase())) return;
        if (el.getAttribute('aria-hidden') === 'true') return;   // hidden twin of a custom dropdown
      }
      items.push({ el: el, custom: isComboboxInput(el) });
    });

    Array.prototype.forEach.call(document.querySelectorAll(CUSTOM_TRIGGER_SELECTOR), function (el) {
      if (/^(INPUT|SELECT|TEXTAREA|OPTION|LI|UL|BUTTON|FORM|BODY|HTML)$/.test(el.tagName)) return;
      if (el.closest('[role="listbox"], [role="menu"]')) return;           // the popup list itself
      if (el.querySelector(OPTION_SELECTOR)) return;                        // container holding the list
      if (Array.prototype.some.call(el.querySelectorAll(CONTROL_SELECTOR), function (c) {
        return c.getAttribute('aria-hidden') !== 'true';
      })) return;                                                           // container of real controls
      if (cleanText(el.textContent).length > 80) return;
      if (items.some(function (i) { return i.el === el || i.el.contains(el); })) return;
      // keep only the innermost trigger
      if (items.some(function (i) { return i.custom && el.contains(i.el); })) return;
      items.push({ el: el, custom: true });
    });

    // Drop outer triggers that contain another (inner) trigger, then sort by page order.
    items = items.filter(function (i) {
      return !(i.custom && items.some(function (o) { return o !== i && o.custom && i.el.contains(o.el); }));
    });
    items.sort(function (a, b) {
      return (a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING) ? -1 : 1;
    });
    return items.map(analyse);
  }

  /* -------------------------------- Filling -------------------------------- */

  /**
   * Choose the item matching a saved value from [{ text, value, node }].
   * Tries exact, whole-word, reverse whole-word and single-letter matches; returns
   * null unless exactly one item qualifies at the first stage that finds any.
   */
  function pickItem(items, value) {
    var want = canon(value);
    if (!want) return null;
    var stages = [
      function (o) { return canon(o.text) === want || canon(o.value) === want; },
      function (o) { return new RegExp('\\b' + escapeRegExp(want) + '\\b').test(canon(o.text)); },
      function (o) {
        var t = canon(o.text);
        return t.length > 1 && new RegExp('\\b' + escapeRegExp(t) + '\\b').test(want);
      },
      function (o) {
        var t = canon(o.text);
        return t.length === 1 && want.charAt(0) === t;
      }
    ];
    for (var i = 0; i < stages.length; i++) {
      var found = items.filter(stages[i]);
      if (found.length === 1) return found[0];
      if (found.length > 1) return null;
    }
    return null;
  }

  /**
   * Set a value the way a person typing would, so React/Angular forms notice.
   * The prototype's native setter bypasses framework value-tracking, then
   * bubbling events tell the page the value changed.
   */
  function setNativeValue(el, value) {
    var proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype
      : el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
  }

  function fireEvents(el) {
    ['input', 'change', 'blur'].forEach(function (type) {
      el.dispatchEvent(new Event(type, { bubbles: true }));
    });
  }

  /** Fill a normal input / textarea / native select. Returns { ok } or { ok:false, reason }. */
  function fillNative(el, value) {
    if (el.tagName === 'SELECT') {
      var items = Array.prototype.filter.call(el.options, function (o) {
        return !o.disabled && !isPlaceholderOption(o);
      }).map(function (o) { return { text: o.text, value: o.value, node: o }; });
      var chosen = pickItem(items, value);
      if (!chosen) return { ok: false, reason: 'saved value is not among the dropdown options' };
      setNativeValue(el, chosen.value);
      chosen.node.selected = true;
    } else {
      if (el.maxLength > 0 && value.length > el.maxLength) {
        return { ok: false, reason: 'saved value is longer than the field allows' };
      }
      setNativeValue(el, value);
    }
    fireEvents(el);
    filledElements.add(el);
    return { ok: true };
  }

  /* ---- Custom dropdowns: open, pick the matching option, as a person would ---- */

  /** Dispatch the mouse events a real click produces (some libraries react to mousedown). */
  function clickLikeUser(node) {
    var opts = { bubbles: true, cancelable: true, view: window, button: 0 };
    if (window.PointerEvent) node.dispatchEvent(new PointerEvent('pointerdown', opts));
    node.dispatchEvent(new MouseEvent('mousedown', opts));
    if (window.PointerEvent) node.dispatchEvent(new PointerEvent('pointerup', opts));
    node.dispatchEvent(new MouseEvent('mouseup', opts));
    node.dispatchEvent(new MouseEvent('click', opts));
  }

  /** Visible option-like elements anywhere in the page (lists are often rendered in a portal). */
  function visibleOptionNodes(trigger) {
    var all = Array.prototype.slice.call(document.querySelectorAll(OPTION_SELECTOR));
    return all.filter(function (n) {
      if (n === trigger || n.contains(trigger)) return false;
      if (!isVisible(n)) return false;
      var t = cleanText(n.textContent);
      if (!t || t.length > 60) return false;
      return !n.querySelector(OPTION_SELECTOR);   // leaf options only
    });
  }

  async function fillCustomDropdown(el, value) {
    var before = new Set(visibleOptionNodes(el));
    clickLikeUser(el);

    var options = [];
    for (var i = 0; i < 20; i++) {           // wait up to ~1.6 s for the list to appear
      await sleep(80);
      options = visibleOptionNodes(el).filter(function (n) { return !before.has(n); });
      if (options.length) break;
    }
    if (!options.length) {
      return { ok: false, reason: 'dropdown options did not appear' };
    }

    var items = options.map(function (n) { return { text: cleanText(n.textContent), value: '', node: n }; });
    var chosen = pickItem(items, value);
    if (!chosen) {
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      return { ok: false, reason: 'saved value is not among the dropdown options' };
    }
    clickLikeUser(chosen.node);
    await sleep(150);
    filledElements.add(el);
    return { ok: true };
  }

  /** Value to type for a rule, or '' if nothing is saved for it. */
  function valueFor(rule, mode, data) {
    var source = mode === 'general' ? (data.general || {}) : (data.profile || {});
    var v = rule.derive ? rule.derive(source) : source[rule.key];
    return typeof v === 'string' ? v.trim() : (typeof v === 'number' ? String(v) : '');
  }

  /**
   * Autofill pass. mode = 'general' | 'profile'.
   * Rules without a saved value are ignored. Fields that already contain a value
   * are never overwritten. Without `multi`, only the first empty match is filled
   * (for profiles this naturally moves to the next occupant row on each click).
   */
  async function fill(mode, data) {
    var report = { ok: true, mode: mode, filled: [], skipped: [], notes: [] };
    var rules = ALL_RULES.filter(function (r) { return r.scope === mode; });
    var analysed = scan();
    var usable = analysed.filter(function (a) { return a.status === 'matched' && a.visible && a.editable; });

    var ambiguousKeys = new Set();
    analysed.forEach(function (a) {
      if (a.status === 'ambiguous') a.tied.forEach(function (k) { ambiguousKeys.add(k); });
    });

    for (var r = 0; r < rules.length; r++) {
      var rule = rules[r];
      var value = valueFor(rule, mode, data);
      if (!value) continue;

      var matches = usable.filter(function (a) { return a.key === rule.key; });
      if (!matches.length) {
        // Split-name rules are optional: stay quiet when the form simply has a single Name box.
        if (rule.derive && !ambiguousKeys.has(rule.key)) continue;
        report.skipped.push({
          label: rule.label,
          reason: ambiguousKeys.has(rule.key)
            ? 'ambiguous: more than one possible field, left untouched'
            : 'no matching field found on the page'
        });
        continue;
      }

      var empties = matches.filter(function (a) { return isEmpty(a, rule) && !filledElements.has(a.el); });
      if (!empties.length) {
        var byUs = matches.some(function (a) { return filledElements.has(a.el); });
        report.skipped.push({
          label: rule.label,
          reason: byUs ? 'already filled by this extension' : 'field already has a value'
        });
        continue;
      }

      var targets = rule.multi ? empties : [empties[0]];
      for (var t = 0; t < targets.length; t++) {
        var a = targets[t];
        var res = a.custom ? await fillCustomDropdown(a.el, value) : fillNative(a.el, value);
        if (res.ok) {
          report.filled.push({ label: rule.label, target: a.label + (a.weak ? ' (nearby text)' : '') });
        } else {
          report.skipped.push({ label: rule.label, reason: res.reason });
        }
      }
      if (mode === 'general' && !rule.multi && empties.length > 1) {
        report.notes.push((empties.length - 1) + ' more field(s) also looked like "' + rule.label + '" and were left untouched.');
      }
    }

    if (!report.filled.length && !report.skipped.length) {
      report.notes.push('Nothing to fill: no saved values for this action.');
    }
    return report;
  }

  /* ------------------------------- Diagnostics ----------------------------- */

  /** List detected controls and how they were classified. Never includes values. */
  function diagnose() {
    var labelByKey = {};
    ALL_RULES.forEach(function (r) { labelByKey[r.key] = r.label; });

    var rows = scan().slice(0, 300).map(function (a) {
      return {
        tag: a.tag,
        type: a.type,
        label: a.label,
        name: a.el.getAttribute('name') || '',
        id: a.el.id || '',
        placeholder: a.el.getAttribute('placeholder') || '',
        visible: a.visible,
        editable: a.editable,
        status: a.status,
        match: a.key ? labelByKey[a.key] : '',
        tied: a.tied.map(function (k) { return labelByKey[k]; })
      };
    });
    function count(type) { return document.querySelectorAll('input[type="' + type + '"]').length; }
    return {
      ok: true,
      rows: rows,
      extras: {
        radio: count('radio'), checkbox: count('checkbox'), file: count('file'),
        iframes: document.querySelectorAll('iframe').length
      }
    };
  }

  /* -------------------------------- Messaging ------------------------------ */

  chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    if (!msg || typeof msg.type !== 'string' || sender.id !== chrome.runtime.id) return;
    try {
      if (msg.type === 'TTDAF_PING') {
        sendResponse({ ok: true });
      } else if (msg.type === 'TTDAF_DIAGNOSE') {
        sendResponse(diagnose());
      } else if (msg.type === 'TTDAF_FILL') {
        if ((msg.mode !== 'general' && msg.mode !== 'profile') || !msg.data || typeof msg.data !== 'object') {
          sendResponse({ ok: false, error: 'Invalid fill request.' });
        } else {
          // Filling custom dropdowns is asynchronous, so answer later and keep the channel open.
          fill(msg.mode, msg.data).then(sendResponse, function (err) {
            sendResponse({ ok: false, error: String((err && err.message) || err) });
          });
          return true;
        }
      }
    } catch (err) {
      sendResponse({ ok: false, error: String((err && err.message) || err) });
    }
  });
})();
