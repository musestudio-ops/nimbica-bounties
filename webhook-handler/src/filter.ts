export interface FilterConfig {
  /** Events that may trigger a deploy. Default: push, workflow_run. */
  events?: string[];
  /** Branches that may trigger (push / workflow_run head branch). Default: main. Empty = all. */
  branches?: string[];
  /** Only trigger workflow_run deploys when the run succeeded. Default: true. */
  workflowSuccessOnly?: boolean;
  /** Ignore pushes whose changed files are all under these prefixes. */
  ignorePaths?: string[];
}

export interface DeployDecision {
  trigger: boolean;
  reason: string;
  summary: {
    event: string;
    repo: string;
    ref: string;
    branch: string;
    sha: string;
    actor: string;
  };
}

type Json = Record<string, unknown>;

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function changedFiles(payload: Json): string[] {
  const commits = Array.isArray(payload.commits) ? payload.commits : [];
  const files = new Set<string>();
  for (const c of commits) {
    const commit = c as Json;
    for (const key of ["added", "modified", "removed"]) {
      const list = commit[key];
      if (Array.isArray(list)) for (const f of list) if (typeof f === "string") files.add(f);
    }
  }
  return [...files];
}

/** Decide whether a GitHub webhook delivery should trigger a deployment build. */
export function decideDeploy(
  event: string,
  payload: Json,
  config: FilterConfig = {},
): DeployDecision {
  const events = config.events ?? ["push", "workflow_run"];
  const branches = config.branches ?? ["main"];
  const successOnly = config.workflowSuccessOnly ?? true;
  const ignorePaths = config.ignorePaths ?? ["docs/", ".github/"];

  const repo = str((payload.repository as Json | undefined)?.full_name);
  const ref = str(payload.ref);
  const branch =
    event === "workflow_run"
      ? str((payload.workflow_run as Json | undefined)?.head_branch)
      : ref.replace(/^refs\/heads\//, "");
  const sha =
    event === "workflow_run"
      ? str((payload.workflow_run as Json | undefined)?.head_sha)
      : str(payload.after);
  const actor = str((payload.sender as Json | undefined)?.login);
  const summary = { event, repo, ref, branch, sha, actor };
  const no = (reason: string): DeployDecision => ({ trigger: false, reason, summary });
  const yes = (reason: string): DeployDecision => ({ trigger: true, reason, summary });

  if (event === "ping") return no("ping delivery (webhook test)");
  if (!events.includes(event)) return no(`event "${event}" is not configured to deploy`);

  if (event === "push") {
    if (payload.deleted === true) return no("branch deleted");
    if (!ref.startsWith("refs/heads/")) return no(`ref "${ref}" is not a branch push`);
    if (branches.length > 0 && !branches.includes(branch)) {
      return no(`branch "${branch}" is not in the deploy list`);
    }
    const files = changedFiles(payload);
    if (
      files.length > 0 &&
      ignorePaths.length > 0 &&
      files.every((f) => ignorePaths.some((p) => f.startsWith(p)))
    ) {
      return no("all changed files are under ignored paths");
    }
    return yes(`push to ${branch}`);
  }

  if (event === "workflow_run") {
    if (str(payload.action) !== "completed") return no("workflow_run not completed");
    const conclusion = str((payload.workflow_run as Json | undefined)?.conclusion);
    if (successOnly && conclusion !== "success") {
      return no(`workflow concluded "${conclusion}", success required`);
    }
    if (branches.length > 0 && !branches.includes(branch)) {
      return no(`branch "${branch}" is not in the deploy list`);
    }
    return yes(`workflow succeeded on ${branch}`);
  }

  if (event === "pull_request") {
    if (str(payload.action) !== "closed") return no("pull_request not closed");
    const pr = payload.pull_request as Json | undefined;
    if (pr?.merged !== true) return no("pull request closed without merge");
    const base = str((pr?.base as Json | undefined)?.ref);
    if (branches.length > 0 && !branches.includes(base)) {
      return no(`base branch "${base}" is not in the deploy list`);
    }
    return yes(`pull request merged into ${base}`);
  }

  return no(`no rule for event "${event}"`);
}
