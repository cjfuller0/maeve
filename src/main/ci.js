// GitHub Actions status for a branch, looked up with `gh` in the background and cached:
// the runs for the newest commit that has any, and what the one that matters is doing.
const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");

const RUN_FIELDS = "databaseId,workflowName,status,conclusion,headSha,headBranch,event,url,createdAt";
const BUSY_MS = 15_000; // while something runs
const IDLE_MS = 60_000; // to notice a new push
const ERROR_MS = 5 * 60_000; // offline, not on GitHub, no access

/** Does the repo have any GitHub Actions workflows? */
function hasWorkflows(root) {
  try {
    return fs.readdirSync(path.join(root, ".github", "workflows")).some((f) => /\.ya?ml$/i.test(f));
  } catch {
    return false;
  }
}

/** One word for a run, job or step. */
function stateOf({ status, conclusion }) {
  if (status !== "completed") return status === "in_progress" ? "running" : status === "waiting" ? "waiting" : "queued";
  if (["success", "neutral", "skipped"].includes(conclusion)) return "passed";
  if (conclusion === "action_required") return "waiting";
  if (conclusion === "cancelled" || conclusion === "stale") return "cancelled";
  return "failed"; // failure, timed_out, startup_failure
}

// the first of these that any run is in is the state of the whole
const ORDER = ["failed", "running", "waiting", "queued", "cancelled", "passed"];

/** The runs that count: for the newest commit, the latest of each workflow (and event, and
 * branch: the same commit can be on two). */
function currentRuns(runs) {
  const byDate = [...runs].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  const seen = new Set();
  return byDate.filter((r) => {
    const key = `${r.workflowName}\0${r.event}\0${r.headBranch || ""}`;
    if (r.headSha !== byDate[0].headSha || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** The run to describe: the most pressing one. */
function leadRun(current) {
  return ORDER.map((s) => current.find((r) => stateOf(r) === s)).find(Boolean) || null;
}

/** What a run's jobs are doing: "1/2 jobs · Unit tests", or where it failed. */
function describeJobs(state, jobs) {
  const failed = jobs.filter((j) => stateOf(j) === "failed");
  if (state === "failed") {
    const j = failed[0];
    if (!j) return "";
    const step = (j.steps || []).find((s) => stateOf(s) === "failed");
    return `${j.name}${step ? ` › ${step.name}` : ""}${failed.length > 1 ? ` (+${failed.length - 1} more)` : ""}`;
  }
  if (state !== "running") return "";
  const parts = [];
  if (jobs.length > 1) parts.push(`${jobs.filter((j) => j.status === "completed").length}/${jobs.length} jobs`);
  if (failed.length) parts.push(`${failed.length} failed`);
  const active = jobs.find((j) => stateOf(j) === "running");
  const step = (active?.steps || []).find((s) => stateOf(s) === "running");
  if (step || active) parts.push((step || active).name);
  return parts.join(" · ");
}

/** {state, workflow, detail, url, title} for the sidebar, or null if nothing has run.
 * branch: the one checked out. */
function summarize(runs, jobs = [], branch = null) {
  const current = currentRuns(runs);
  const lead = leadRun(current);
  if (!lead) return null;
  // a job that failed won't be undone by those still going
  const over = stateOf(lead) === "running" && jobs.some((j) => stateOf(j) === "failed");
  const state = over ? "failed" : stateOf(lead);
  const other = (r) => (branch && r.headBranch && r.headBranch !== branch ? r.headBranch : null);
  const left = over ? jobs.filter((j) => j.status !== "completed").length : 0;
  const detail = [other(lead) && `on ${other(lead)}`, describeJobs(state, jobs), left && `${left} still going`].filter(Boolean).join(" · ");
  const lines = current.map((r) => `${r.workflowName} (${r.event}${other(r) ? `, ${other(r)}` : ""}): ${stateOf(r)}`);
  for (const j of jobs) {
    const step = (j.steps || []).find((s) => ["running", "failed"].includes(stateOf(s)));
    lines.push(`  ${j.name}: ${stateOf(j)}${step ? `, ${step.name}` : ""}`);
  }
  return {
    state, sha: lead.headSha, workflow: lead.workflowName, detail, url: lead.url, at: Date.parse(lead.createdAt) || 0,
    title: `GitHub Actions for commit ${String(lead.headSha).slice(0, 7)}\n${lines.join("\n")}`,
  };
}

// how test runners, compilers and linters begin a line about something that failed
const FAILURE = /^\s*(not ok\b|[✖✗✘×●]\s|FAIL(ED|URE)?\b|---\s*FAIL|E\s{2,}\S|\S*(Error|Exception|Panic)\b.{0,3}:|(fatal )?error(\[\w+\])?:|thread '.*' panicked|Traceback \(|\d+\) \S)|\berror( TS\d+)?: |(^\s*|:)\d+:\d+:?\s+error\b/;

/** What matters of what a step printed, without gh's columns, times and colours: the lines
 * about what failed with what follows them (in a long test run that isn't at the end), then
 * the last ones up to its last error. */
function readable(log, { lines = 120, after = 12, tail = 25, most = 8000 } = {}) {
  const all = log.replace(/\r/g, "").split("\n").map((l) => l.replace(/^[^\t]*\t[^\t]*\t/, "").replace(/^\ufeff?\d{4}-\d\d-\d\dT[\d:.]+Z ?/, "").replace(/\x1b\[[\d;?]*[A-Za-z]/g, ""));
  // after it come the steps that tidy up
  const last = all.findLastIndex((l) => l.startsWith("##[error]"));
  const kept = all.slice(0, last < 0 ? undefined : last + 1).filter((l) => !/^##\[(group|endgroup|debug)\]/.test(l))
    .map((l) => (l.length > 400 ? `${l.slice(0, 400)}…` : l).replace(/^##\[error\]/, "Error: "));
  while (kept.length && !kept.at(-1).trim()) kept.pop();
  const show = new Set();
  const failed = kept.flatMap((l, i) => (FAILURE.test(l) ? [i] : []));
  // the first failure often is the cause of the others
  const end = kept.length - (failed.some((i) => i < kept.length - tail) ? tail : lines);
  for (let i = Math.max(0, end); i < kept.length; i++) show.add(i);
  let size = [...show].reduce((n, i) => n + kept[i].length + 1, 0);
  for (const f of failed) {
    for (let i = Math.max(0, f - 1); i <= f + after && i < kept.length && show.size < lines && size < most; i++) if (!show.has(i)) { show.add(i); size += kept[i].length + 1; }
  }
  const at = [...show].sort((a, b) => a - b);
  const out = at.map((i, n) => (n && i > at[n - 1] + 1 ? `[…]\n${kept[i]}` : kept[i])).join("\n").trim();
  return out.length > most * 1.5 ? `${out.slice(0, most)}\n[…]\n${out.slice(-most / 2)}` : out;
}

class CICache {
  constructor(gh, onUpdate) {
    this.onUpdate = onUpdate;
    this.cache = new Map(); // root\0branch -> {until, info}
    this.pending = new Set();
    this.text = gh ? (args, cwd, timeout = 20_000) => new Promise((resolve, reject) => {
      execFile(gh, args, { cwd, timeout, maxBuffer: 64 << 20 }, (err, out) => (err ? reject(err) : resolve(out)));
    }) : null;
    this.run = gh ? async (args, cwd) => JSON.parse(await this.text(args, cwd)) : null;
  }

  /** What is known now; looks it up again in the background when that is old. */
  get(root, branch, repo = null) {
    if (!this.run || !branch || !(repo || (root && hasWorkflows(root)))) return null;
    const key = `${repo || root}\0${branch}`;
    const hit = this.cache.get(key);
    if ((!hit || Date.now() > hit.until) && !this.pending.has(key)) {
      this.pending.add(key);
      this.fetch(root, branch, repo)
        .catch(() => ({ info: null, ttl: ERROR_MS }))
        .then(({ info, ttl }) => {
          this.cache.set(key, { info, until: Date.now() + ttl });
          this.pending.delete(key);
          this.onUpdate();
        });
    }
    return hit ? hit.info : null;
  }

  async fetch(root, branch, repo) {
    const at = repo ? ["--repo", repo] : [];
    if (repo) root = undefined;
    const runs = await this.run(["run", "list", ...at, `--branch=${branch}`, "--limit", "20", "--json", RUN_FIELDS], root);
    // the same commit elsewhere: pushed to main as well, say, where more may be checked
    const sha = currentRuns(runs)[0]?.headSha;
    const twins = sha ? await this.run(["run", "list", ...at, `--commit=${sha}`, "--limit", "20", "--json", RUN_FIELDS], root).catch(() => []) : [];
    for (const r of twins) if (r.headSha === sha && !runs.some((x) => x.databaseId === r.databaseId)) runs.push(r);
    const current = currentRuns(runs);
    const lead = leadRun(current);
    let jobs = [];
    if (lead && ["running", "failed"].includes(stateOf(lead))) {
      // the status is still worth showing without its jobs
      jobs = await this.run(["run", "view", ...at, String(lead.databaseId), "--json", "jobs"], root).then((r) => r.jobs || [], () => []);
    }
    const busy = current.some((r) => r.status !== "completed");
    return { info: summarize(runs, jobs, branch), ttl: busy ? BUSY_MS : IDLE_MS };
  }

  /** What failed for a commit, with the end of each log: [{workflow, job, step, log, more}].
   * url: of one of its runs, which says where to ask. more: the command for the whole log. */
  async failures(url, sha) {
    const [, host, slug] = String(url).match(/^https:\/\/([\w.-]+)\/([\w.-]+\/[\w.-]+)\/actions\/runs\/\d+/) || [];
    if (!this.run || !slug || !/^[0-9a-f]{7,64}$/.test(sha)) throw new Error("there is no GitHub run to look at");
    const at = ["--repo", `${host}/${slug}`];
    const runs = currentRuns((await this.run(["run", "list", ...at, `--commit=${sha}`, "--limit", "20", "--json", RUN_FIELDS])).filter((r) => r.headSha === sha));
    const found = await Promise.all(runs.filter((r) => ["failed", "running"].includes(stateOf(r))).map(async (r) => {
      const jobs = await this.run(["run", "view", ...at, String(r.databaseId), "--json", "jobs"]).then((x) => x.jobs || []);
      const failed = jobs.filter((j) => stateOf(j) === "failed");
      // one that didn't get as far as a job: its workflow file is wrong, say
      if (!failed.length && stateOf(r) === "failed") return [{ workflow: r.workflowName, job: null, step: null, id: null, run: r.databaseId }];
      return failed.map((j) => ({ workflow: r.workflowName, job: j.name, step: (j.steps || []).find((s) => stateOf(s) === "failed")?.name || null, id: j.databaseId, run: r.databaseId }));
    }));
    const all = found.flat();
    return Promise.all(all.map(async ({ id, run, ...f }, i) => {
      const more = id ? `gh run view --repo ${slug} --job ${id} --log-failed` : `gh run view --repo ${slug} ${run}`;
      if (!id || i >= 4) return { ...f, log: null, more };
      // the second way also has a finished job's log while others still run
      const log = await this.text(["run", "view", ...at, "--job", String(id), "--log-failed"], undefined, 60_000).then((t) => t.trim() || Promise.reject(new Error("empty")))
        .catch(() => this.text(["api", "--hostname", host, `repos/${slug}/actions/jobs/${id}/logs`], undefined, 60_000)).catch(() => "");
      return { ...f, log: readable(log) || null, more };
    }));
  }
}

module.exports = { readable, CICache, summarize, hasWorkflows, stateOf };
