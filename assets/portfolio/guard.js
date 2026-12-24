/* Maarg's output guard, rewritten from backend/app/guard.py so it can run in a browser.
   Plain word, amount and date checks. No model involved. The records are invented. */
(function (root) {
  "use strict";
  var FILE = {
    terms: ["cl-1899", "cl-2011", "cl-2048", "cl-2102", "cl-3001", "diagnosis report", "office note", "pathology report"],
    emails: ["margaret@email.com", "ava.lopez@email.com", "matian@example.com", "yawen.li@gmail.com", "yawen.li@example.com"],
    phones: ["6505212836", "6503882920", "6502088799", "6505212830"],
    dobs: ["1985-03-15", "1990-08-21", "1964-09-10", "1989-12-03"],
    ids: ["4472", "9180", "6688", "5317"]
  };
  var NAMES = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
  var MONTHS = {};
  NAMES.forEach(function (m, i) { MONTHS[m] = i + 1; MONTHS[m.slice(0, 3)] = i + 1; });
  var MON = Object.keys(MONTHS).sort(function (a, b) { return b.length - a.length; }).join("|");
  var ISO = /\b(\d{4})-(\d{2})-(\d{2})\b/g;
  var MDY = new RegExp("\\b(" + MON + ")\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?\\b", "gi");
  var DMY = new RegExp("\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(" + MON + ")\\.?(?:,?\\s+(\\d{4}))?\\b", "gi");
  var MONEY = /\$\s?(\d[\d,]*(?:\.\d{1,2})?)/g;
  var CLAIM = /\bCL-\d+\b/gi;
  var SENT = /\b(?:i(?:'|’)?ve|i have|has been|have been|was|is now|just)\s+(?:sent|emailed|delivered)\b/i;
  var TRANSFER = /\b(?:transferring you|i(?:'|’)?ve transferred|connecting you now|i(?:'|’)?ve connected you|you(?:'|’)?re now connected)\b/i;

  function p2(n) { return (n < 10 ? "0" : "") + n; }
  function each(re, text, fn) { var m; re.lastIndex = 0; while ((m = re.exec(text))) { fn(m); if (!m[0]) re.lastIndex++; } }

  function dates(text) {
    var out = [];
    function put(year, month, day, m) {
      if (day >= 1 && day <= 31) out.push({ key: (year ? year + "-" : "") + p2(month) + "-" + p2(day), at: m.index, len: m[0].length });
    }
    each(ISO, text, function (m) {
      out.push({ key: m[1] + "-" + m[2] + "-" + m[3], at: m.index, len: m[0].length }, { key: m[2] + "-" + m[3], at: m.index, len: m[0].length });
    });
    each(MDY, text, function (m) { put(m[3], MONTHS[m[1].toLowerCase()], +m[2], m); });
    each(DMY, text, function (m) { put(m[3], MONTHS[m[2].toLowerCase()], +m[1], m); });
    return out;
  }
  function money(text) {
    var out = [];
    each(MONEY, text, function (m) { out.push({ key: parseFloat(m[1].replace(/,/g, "")).toFixed(2), at: m.index, len: m[0].length }); });
    return out;
  }
  function bare(text) {
    return (text.match(/\b\d{1,3}(?:,\d{3})*(?:\.\d{2})?\b|\b\d+\.\d{2}\b/g) || []).map(function (v) { return parseFloat(v.replace(/,/g, "")).toFixed(2); });
  }
  function find(text, needle) { var out = [], i = -1; while ((i = text.indexOf(needle, i + 1)) >= 0) out.push({ at: i, len: needle.length }); return out; }

  /* reply: the draft. released: text of the facts the code released. said: what the caller typed.
     kinds: actions that really happened this turn. Returns the problems, each with where it is. */
  function check(reply, released, said, kinds) {
    var allowed = (released + "\n" + said.join("\n")).toLowerCase(), low = reply.toLowerCase(), out = [];
    function add(text, marks) {
      for (var i = 0; i < out.length; i++) if (out[i].text === text) { out[i].marks = out[i].marks.concat(marks); return; }
      out.push({ text: text, marks: marks });
    }
    FILE.terms.forEach(function (t) { if (low.indexOf(t) >= 0 && allowed.indexOf(t) < 0) add("mentions unreleased claim detail '" + t + "'", find(low, t)); });
    FILE.emails.forEach(function (e) { if (low.indexOf(e) >= 0) add("reveals a full email address (use the masked form)", find(low, e)); });
    var digits = reply.replace(/[^\d]/g, "");
    FILE.phones.forEach(function (p) {
      if (digits.indexOf(p) >= 0) {
        var m = reply.match(new RegExp(p.split("").join("[^\\d]*")));
        add("repeats a phone number from the record", m ? [{ at: m.index, len: m[0].length }] : []);
      }
    });
    var inReply = dates(reply), inAllowed = dates(allowed);
    var okDays = inAllowed.map(function (d) { return d.key.slice(-5); });
    FILE.dobs.forEach(function (d) {
      var day = d.slice(5), hits = inReply.filter(function (x) { return x.key === day; });
      if (reply.indexOf(d) >= 0) add("repeats a date of birth", find(reply, d));
      else if (hits.length && okDays.indexOf(day) < 0) add("repeats a date of birth", hits);
    });
    FILE.ids.forEach(function (n) {
      var marks = [];
      each(new RegExp("(^|[^\\d])(" + n + ")(?!\\d)", "g"), reply, function (m) { marks.push({ at: m.index + m[1].length, len: 4 }); });
      if (marks.length) add("repeats government ID digits", marks);
    });
    var okMoney = money(allowed).map(function (m) { return m.key; }).concat(bare(allowed));
    money(reply).forEach(function (m) { if (okMoney.indexOf(m.key) < 0) add("amount $" + m.key + " is not in the released facts", [m]); });
    var okIds = (allowed.match(CLAIM) || []).map(function (s) { return s.toUpperCase(); });
    each(CLAIM, reply, function (m) { var id = m[0].toUpperCase(); if (okIds.indexOf(id) < 0) add("claim id " + id + " is not in the released facts", [{ at: m.index, len: m[0].length }]); });
    var okFull = inAllowed.map(function (d) { return d.key; });
    inReply.forEach(function (d) {
      if ((d.key.length === 10 && okFull.indexOf(d.key) < 0) || (d.key.length === 5 && okDays.indexOf(d.key) < 0)) add("date " + d.key + " is not in the released facts", [d]);
    });
    if (kinds.indexOf("EMAIL_SENT") < 0) {
      var done = false;
      each(/[\s\S]+?(?:[.!?](?=\s)|\n+|$)/g, reply, function (x) {
        if (done) return;
        var line = x[0], m = SENT.exec(line);
        var about = /\bsummary\b/i.test(line) || (/\be-?mail\b/i.test(line) && !/permission|consent|approval|request/i.test(line));
        if (m && about) { done = true; add("claims the email summary was sent, but it was not", [{ at: x.index + m.index, len: m[0].length }]); }
      });
    }
    var t = TRANSFER.exec(reply);
    if (kinds.indexOf("HANDOFF_TO_HUMAN") < 0 && t) add("claims a transfer happened, but no handoff was made", [{ at: t.index, len: t[0].length }]);
    return out;
  }
  root.Guard = { check: check, dates: dates };
})(typeof window !== "undefined" ? window : globalThis);
if (typeof module !== "undefined") module.exports = globalThis.Guard;
