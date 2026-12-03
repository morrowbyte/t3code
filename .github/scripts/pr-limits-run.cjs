// The runner's Node runtime supplies fetch. Keep transport separate from PR policy decisions.
const { readFileSync } = require("node:fs");
const { enforceOpenLimit, sweep } = require("./pr-limits.cjs");

function shouldDryRun(env) {
  if (env.PR_LIMITS_ENFORCE !== "true" || !env.DEFAULT_BRANCH) return true;
  if (env.GITHUB_EVENT_NAME === "workflow_dispatch") {
    return (
      env.PR_LIMITS_DRY_RUN !== "false" || env.GITHUB_REF !== `refs/heads/${env.DEFAULT_BRANCH}`
    );
  }
  return !["schedule", "pull_request_target"].includes(env.GITHUB_EVENT_NAME);
}

function githubClient(token, repo, dryRun, fetchImpl = fetch) {
  const root = `/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}`;
  const segment = encodeURIComponent;
  async function request(method, path, body, readOnly = false) {
    // GraphQL has a POST transport even for queries; no REST mutations in a dry run.
    if (dryRun && method !== "GET" && !readOnly) throw new Error("Write refused in dry run");
    const result = await fetchImpl(`https://api.github.com${path}`, {
      method,
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "Content-Type": "application/json",
        "User-Agent": "morrowbyte-pr-limits",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!result.ok) {
      // Numeric HTTP status preserves bounded read retries and benign deleted-label 404s.
      throw Object.assign(new Error(`GitHub API returned HTTP ${result.status}`), {
        status: result.status,
      });
    }
    return result.status === 204 ? undefined : result.json();
  }
  const issue = (number) => `${root}/issues/${segment(number)}`;
  return {
    async graphql(query, variables) {
      // All call sites supply static queries. Reject mutations even if a future caller adds one.
      if (!query.trimStart().startsWith("query ")) throw new Error("Expected a GraphQL query");
      const result = await request("POST", "/graphql", { query, variables }, true);
      if (result.errors?.length || !result.data) throw new Error("GitHub GraphQL query failed");
      return result.data;
    },
    rest: {
      issues: {
        removeLabel: ({ issue_number, name }) =>
          request("DELETE", `${issue(issue_number)}/labels/${segment(name)}`),
        addLabels: ({ issue_number, labels }) =>
          request("POST", `${issue(issue_number)}/labels`, { labels }),
        createComment: ({ issue_number, body }) =>
          request("POST", `${issue(issue_number)}/comments`, { body }),
      },
      pulls: {
        update: ({ pull_number, state }) =>
          request("PATCH", `${root}/pulls/${segment(pull_number)}`, { state }),
      },
      repos: {
        getCollaboratorPermissionLevel: async ({ username }) => ({
          data: await request("GET", `${root}/collaborators/${segment(username)}/permission`),
        }),
      },
    },
  };
}

async function main(env) {
  const repoMatch = /^([\w.-]+)\/([\w.-]+)$/.exec(env.GITHUB_REPOSITORY ?? "");
  if (!repoMatch || !env.GH_TOKEN) throw new Error("Missing GitHub repository or runner token");
  if (!["pull_request_target", "schedule", "workflow_dispatch"].includes(env.GITHUB_EVENT_NAME)) {
    throw new Error("Unsupported GitHub event");
  }
  const repo = { owner: repoMatch[1], repo: repoMatch[2] };
  const dryRun = shouldDryRun(env);
  const github = githubClient(env.GH_TOKEN, repo, dryRun);
  const core = {
    info: console.log,
    warning: (message) => console.warn(`Warning: ${message}`),
    notice: (message) => console.log(`Notice: ${message}`),
  };
  if (dryRun) console.log("PR Limits is running in dry-run mode; no PRs will be changed.");
  if (env.GITHUB_EVENT_NAME === "pull_request_target") {
    const payload = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"));
    await enforceOpenLimit({ github, context: { repo, payload }, core, dryRun });
  } else {
    await sweep({ github, context: { repo }, core, dryRun });
  }
}

if (require.main === module) {
  main(process.env).catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
module.exports = { githubClient, shouldDryRun };
