/**
 * fieldmap.js
 *
 * PURPOSE: the single place that defines (a) which details the extension saves and
 * (b) how each one is recognised on the web page. It is loaded by BOTH the popup
 * (to build the forms) and the content script (to match page fields).
 *
 * TO ADD OR FIX A MAPPING LATER: edit only this file.
 *   - key       : storage key inside the saved object
 *   - scope     : 'general' (reusable details) or 'profile' (one occupant)
 *   - label     : text shown in the popup and in result reports
 *   - ui        : how the popup renders the input
 *   - include   : regexes tested against NORMALISED label text (lowercase, words
 *                 separated by single spaces, camelCase split). Any match counts.
 *   - exclude   : regexes that veto a match
 *   - types     : optional ['select'] or ['input'] to restrict the element kind
 *   - multi     : true = fill every matching empty field (e.g. confirm-email)
 *   - validate  : optional validator name used by the popup (see popup.js)
 *
 * NOTE: these rules are educated guesses. They have NOT been verified against the
 * real accommodation form. Use "Inspect Fields" on the live page to see how the
 * form's labels are detected, then adjust the regexes here.
 */
(function (root) {
  'use strict';

  var FIELDS = [
    // ---------------------------- General details ----------------------------
    {
      key: 'email', scope: 'general', label: 'Email', validate: 'email', multi: true,
      ui: { type: 'email', placeholder: 'name@example.com', autocomplete: 'off' },
      include: [/\be ?mail\b/],
      exclude: [/\botp\b/]
    },
    {
      key: 'mobile', scope: 'general', label: 'Mobile number', validate: 'phone',
      ui: { type: 'tel', placeholder: '10-digit number', autocomplete: 'off' },
      include: [/\b(mobile|phone|cell|whatsapp)\b/, /\bcontact ?(no|number|num)\b/],
      exclude: [/\b(alternate|alternative|alt|secondary|emergency|other)\b/, /\b(otp|code|isd|std|country|name)\b/]
    },
    {
      key: 'altMobile', scope: 'general', label: 'Alternate mobile', validate: 'phone',
      ui: { type: 'tel', placeholder: 'Optional', autocomplete: 'off' },
      include: [
        /\b(alternate|alternative|alt|secondary|emergency)\b.*\b(mobile|phone|contact|cell|number|no)\b/,
        /\b(mobile|phone|contact|cell)\b.*\b(alternate|alternative|alt|secondary|emergency)\b/
      ],
      exclude: [/\botp\b/]
    },
    {
      key: 'address', scope: 'general', label: 'Address', colSpan: 2,
      ui: { type: 'text', placeholder: 'House / street / area', autocomplete: 'off' },
      include: [/\baddress\b/, /\bstreet\b/, /\b(door|house|flat) ?(no|number)\b/],
      exclude: [/\be ?mail\b/, /\bip\b/]
    },
    {
      key: 'city', scope: 'general', label: 'City / Town',
      ui: { type: 'text', placeholder: '', autocomplete: 'off' },
      include: [/\b(city|town)\b/],
      exclude: [/\b(code|country)\b/]
    },
    {
      key: 'state', scope: 'general', label: 'State',
      ui: { type: 'text', placeholder: '', autocomplete: 'off' },
      include: [/\bstate\b/],
      exclude: []
    },
    {
      key: 'country', scope: 'general', label: 'Country',
      ui: { type: 'text', placeholder: '', autocomplete: 'off' },
      include: [/\bcountry\b/],
      exclude: [/\b(code|isd|dial)\b/]
    },
    {
      key: 'pincode', scope: 'general', label: 'Pincode', validate: 'pincode',
      ui: { type: 'text', placeholder: '6 digits', autocomplete: 'off' },
      include: [/\b(pin ?code|pincode|zip|zip ?code|postal|postal ?code)\b/, /\bpin\b/],
      exclude: [/\botp\b/]
    },

    // ---------------------------- Occupant profile ---------------------------
    {
      key: 'fullName', scope: 'profile', label: 'Full name', required: true, colSpan: 2,
      ui: { type: 'text', placeholder: 'As on ID proof', autocomplete: 'off' },
      include: [/\bfull ?name\b/, /\bname\b/],
      exclude: [
        /\b(first|last|sur|middle|given|family|user|login|father|mother|spouse|husband|wife|guardian)\b/,
        /\b(company|organi[sz]ation|bank|relation|nick|file|account|holder|contact|hotel|room|block|cottage|emergency)\b/
      ]
    },
    {
      key: 'age', scope: 'profile', label: 'Age', validate: 'age',
      ui: { type: 'number', placeholder: 'Years', min: 0, max: 120, autocomplete: 'off' },
      include: [/\bage\b/],
      exclude: [/\b(min|max|minimum|maximum)\b/]
    },
    {
      key: 'gender', scope: 'profile', label: 'Gender',
      ui: { type: 'select', options: ['', 'Male', 'Female', 'Other'] },
      include: [/\b(gender|sex)\b/],
      exclude: []
    },
    {
      key: 'idType', scope: 'profile', label: 'ID proof type', types: ['select'],
      ui: { type: 'text', placeholder: 'e.g. Aadhaar', list: ['Aadhaar', 'Passport', 'Voter ID', 'Driving Licence', 'PAN'], autocomplete: 'off' },
      include: [
        /\b(id|identity|photo id|document)( proof)? type\b/,
        /\bproof type\b/,
        /\b(id|identity) proof\b/
      ],
      exclude: [/\b(number|no|num)\b/]
    },
    {
      key: 'idNumber', scope: 'profile', label: 'ID number', types: ['input'],
      ui: { type: 'text', placeholder: 'ID proof number', autocomplete: 'off' },
      include: [
        /\b(id|identity|proof|document|aadhaar|aadhar|passport|voter|pan)\b.*\b(number|no|num)\b/,
        /\b(aadhaar|aadhar)\b/,
        /\buid(ai)?\b/
      ],
      exclude: [/\btype\b/]
    }
  ];

  /**
   * Derived rules: not saved or shown in the popup. Their value is computed from a
   * saved profile field. They exist for forms that split the name in two.
   */
  function splitName(full) {
    var tokens = String(full || '').trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return { first: '', last: '' };
    if (tokens.length === 1) return { first: tokens[0], last: '' };
    var last = tokens.pop();
    return { first: tokens.join(' '), last: last };
  }

  var DERIVED = [
    {
      key: 'firstName', scope: 'profile', label: 'First name (from full name)',
      include: [/\bfirst ?name\b/, /\bgiven name\b/, /\bfname\b/],
      exclude: [],
      derive: function (profile) { return splitName(profile.fullName).first; }
    },
    {
      key: 'lastName', scope: 'profile', label: 'Last name (from full name)',
      include: [/\b(last|sur|family) ?name\b/, /\blname\b/],
      exclude: [],
      derive: function (profile) { return splitName(profile.fullName).last; }
    }
  ];

  /**
   * Fields that must never be touched, whatever else matches. Tested against all
   * label text of a control. This keeps the tool away from CAPTCHA, OTP, payment,
   * and the date / room / slot choices that the user must make manually.
   */
  var BLOCKLIST = /\b(captcha|otp|password|passcode|cvv|credit|debit|upi|payment|coupon|promo|voucher|search|check ?in|check ?out|arrival|departure|date|slot|room)\b/;

  root.TTD_AF_FIELDMAP = {
    version: 1,
    fields: FIELDS,
    derived: DERIVED,
    blocklist: BLOCKLIST
  };
})(typeof window !== 'undefined' ? window : self);
