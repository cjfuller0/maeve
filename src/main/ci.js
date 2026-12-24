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

class CICache {
  constructor(gh, onUpdate) {
    this.onUpdate = onUpdate;
    this.cache = new Map(); // root\0branch -> {until, info}
    this.pending = new Set();
    this.run = gh ? (args, cwd) => new Promise((resolve, reject) => {
      execFile(gh, args, { cwd, timeout: 20_000, maxBuffer: 8 << 20 }, (err, out) => {
        if (err) return reject(err);
        try {
          resolve(JSON.parse(out));
        } catch (e) {
          reject(e);
        }
      });
    }) : null;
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
}

module.exports = { CICache, summarize, hasWorkflows, stateOf };
