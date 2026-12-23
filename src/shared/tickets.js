// Finding the Jira tickets a conversation is about: links to them, and keys like ABC-123.
"use strict";

// what looks like a ticket's key and isn't
const NOT = new Set(("UTF UTF8 SHA MD ISO CVE CWE GHSA GPT RFC AES RSA COVID HTTP HTTPS IEEE ANSI ECMA PEP PR GH MR TLS SSL WCAG ES CP KB EC ED BASE INT UINT FLOAT FIPS NIST LATIN "
  + "WIN OSC CSI DEC VT USB PCI DDR RTX GTX RX CPU GPU ARM CORTEX PS JDK JSR PHP PSR SQL H264 MP MPEG AV BS DIN EN UL API V VER REV STEP PHASE PART TASK ITEM CASE NOTE OPUS CLAUDE SONNET HAIKU FABLE GEMINI LLAMA").split(" "));
const KEY = "[A-Z][A-Z0-9_]{1,14}-[1-9]\\d{0,6}";
const LINK = new RegExp(`https?://[\\w.-]+(?::\\d+)?(?:/[\\w./-]*?)?(?:/(?:browse|issues)/|[?&#][^\\s"'<>)\\]]*?selectedIssue=)(${KEY})\\b`, "g");
const SITE = /https?:\/\/[\w-]+\.atlassian\.net\b/g;
const BARE = new RegExp(`(?<![\\w/.#-])(${KEY})(?![\\w-]|\\.\\w)`, "g");

const projectOf = (key) => key.slice(0, key.lastIndexOf("-"));

/** Where a Jira is, by a link to one of its tickets; null if the link isn't Jira's. */
function siteOf(link) {
  try {
    const u = new URL(link);
    if (/\.atlassian\.net$/i.test(u.hostname)) return u.origin;
    const at = u.pathname.indexOf("/browse/");
    return at < 0 ? null : u.origin + u.pathname.slice(0, at);
  } catch {
    return null;
  }
}

/** A Jira's address as someone might write it -> "https://...", or null. */
function readSite(text) {
  const s = String(text || "").trim();
  if (!s) return null;
  try {
    const u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
    if (!/^https?:$/.test(u.protocol) || u.username || !/[.:]|^localhost$/.test(u.host)) return null;
    return siteOf(u.href) || u.origin + u.pathname.replace(/\/+$/, "");
  } catch {
    return null;
  }
}

class Tickets {
  /** known: {site, projects: {ABC: site}}, shared by all conversations and added to. */
  constructor(known) {
    this.known = known;
    this.found = new Map(); // key -> {key, site, rank, t, title}
    this.jira = false; // whether the user has said the word
    this.n = 0;
  }

  /** Read some text. rank: 3 said by the user or asked of Jira, 1 by the agent or by Jira.
   * trusted: whether it may say where the user's Jira is. */
  read(text, rank, trusted = rank >= 3) {
    if (!/[A-Z0-9_]-\d|atlassian|jira/i.test(text)) return;
    if (trusted) {
      if (/\bjira\b|atlassian/i.test(text)) this.jira = true;
      for (const [site] of text.matchAll(SITE)) this.known.site ||= site;
    }
    for (const m of text.matchAll(LINK)) {
      const site = siteOf(m[0]);
      if (!site) continue;
      // only from what the user or Jira says: a page the agent read could name any site
      if (trusted) {
        this.known.site ||= site;
        this.known.projects[projectOf(m[1])] = site;
      }
      this.add(m[1], rank, site);
    }
    for (const [, key] of text.replace(LINK, " ").matchAll(BARE)) {
      const project = projectOf(key);
      const sure = Object.hasOwn(this.known.projects, project);
      // a key alone could be anything: it has to be a known project's, or Jira the subject
      if (sure || (!NOT.has(project) && (rank >= 3 || this.found.has(key)) && (this.jira || /\b(ticket|story|epic|issue)\b/i.test(text) && this.known.site))) this.add(key, rank);
    }
  }

  add(key, rank, site = null) {
    const had = this.found.get(key);
    this.found.set(key, { key, site: site || had?.site || null, rank: Math.max(rank, had?.rank || 0), t: had && had.rank > rank ? had.t : ++this.n, title: had?.title || "" });
    if (this.found.size > 200) this.found.delete(this.found.keys().next().value);
  }

  /** What a ticket is called, out of what a Jira tool answered. */
  titles(text) {
    for (const m of text.matchAll(new RegExp(`"key"\\s*:\\s*"(${KEY})"[^]{0,4000}?"summary"\\s*:\\s*"((?:\\\\.|[^"\\\\])*)"`, "g"))) {
      const t = this.found.get(m[1]);
      try {
        if (t) t.title = JSON.parse(`"${m[2]}"`).slice(0, 200);
      } catch {
        /* cut off */
      }
    }
  }

  /** The tickets to show, the likeliest first: [{key, url or null, title}]. */
  list(branch = null, max = 3) {
    const all = new Map(this.found);
    for (const m of String(branch || "").toUpperCase().matchAll(new RegExp(`(?:^|[/_-])(${KEY})(?![A-Z0-9])`, "g"))) {
      const project = projectOf(m[1]);
      if (NOT.has(project) || !(this.jira || this.known.site || Object.hasOwn(this.known.projects, project))) continue;
      const had = all.get(m[1]);
      all.set(m[1], { key: m[1], site: null, title: "", t: 0, ...had, rank: Math.max(2, had?.rank || 0) });
    }
    const sorted = [...all.values()].sort((a, b) => b.rank - a.rank || b.t - a.t);
    // what only the agent mentions counts when there is nothing better, and then one
    const good = sorted.filter((t) => t.rank > 1);
    return (good.length ? good.slice(0, max) : sorted.slice(0, 1)).map(({ key, site, title }) => {
      const at = site || this.known.projects[projectOf(key)] || this.known.site;
      return { key, url: at ? `${at}/browse/${key}` : null, title };
    });
  }
}

module.exports = { Tickets, readSite, siteOf };
