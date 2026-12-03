const assert = require("node:assert/strict");
const { test } = require("node:test");
const { githubClient, shouldDryRun } = require("./pr-limits-run.cjs");
const { sweep } = require("./pr-limits.cjs");

const repo = { owner: "morrowbyte", repo: "t3code" };

test("only deliberate dispatches on the default branch can enforce", () => {
  const env = {
    GITHUB_EVENT_NAME: "workflow_dispatch",
    GITHUB_REF: "refs/heads/main",
    DEFAULT_BRANCH: "main",
    PR_LIMITS_ENFORCE: "true",
    PR_LIMITS_DRY_RUN: "false",
  };
  assert.equal(shouldDryRun(env), false);
  assert.equal(shouldDryRun({ ...env, PR_LIMITS_ENFORCE: "" }), true);
  assert.equal(shouldDryRun({ ...env, PR_LIMITS_DRY_RUN: "" }), true);
  assert.equal(shouldDryRun({ ...env, PR_LIMITS_DRY_RUN: "true" }), true);
  assert.equal(shouldDryRun({ ...env, GITHUB_REF: "refs/heads/review" }), true);
  assert.equal(shouldDryRun({ ...env, GITHUB_EVENT_NAME: "schedule" }), false);
  assert.equal(shouldDryRun({ ...env, GITHUB_EVENT_NAME: "pull_request_target" }), false);
  assert.equal(shouldDryRun({ ...env, GITHUB_EVENT_NAME: "push" }), true);
});

test("dry-run sweep reads paginated PRs and never sends a write", async () => {
  const requests = [];
  const github = githubClient("fake-runner-token", repo, true, async (url, options) => {
    assert.equal(url, "https://api.github.com/graphql");
    const { query, variables } = JSON.parse(options.body);
    assert.match(query, /^\s*query /);
    requests.push(variables.cursor);
    const first = variables.cursor === null;
    const nodes = first
      ? []
      : [
          {
            number: 123,
            baseRefName: "main",
            mergeable: "CONFLICTING",
            updatedAt: "2026-01-01T00:00:00.000Z",
            author: { login: "fixture-non-exempt-user" },
            labels: { nodes: [{ name: "vouch:unvouched" }] },
          },
        ];
    return Response.json({
      data: {
        repository: {
          pullRequests: {
            nodes,
            pageInfo: { hasNextPage: first, endCursor: first ? "next-page" : null },
          },
        },
      },
    });
  });
  const messages = [];
  const core = { info: (message) => messages.push(message) };
  assert.deepEqual(await sweep({ github, context: { repo }, core, dryRun: true }), {
    "request-rebase": 1,
  });
  assert.deepEqual(requests, [null, "next-page"]);
  assert(messages.includes("#123 request-rebase (dry run)"));
  await assert.rejects(
    github.rest.issues.createComment({ issue_number: 123, body: "fake" }),
    /Write refused/,
  );
  await assert.rejects(github.graphql("mutation { example }", {}), /Expected a GraphQL query/);
});

test("read failures retain HTTP status and permission lookup keeps the expected shape", async () => {
  const github = githubClient("fake-runner-token", repo, true, async (url, options) => {
    if (url.endsWith("/graphql")) return new Response(null, { status: 502 });
    assert.equal(
      url,
      "https://api.github.com/repos/morrowbyte/t3code/collaborators/fixture/permission",
    );
    assert.equal(options.method, "GET");
    return Response.json({ permission: "write" });
  });
  await assert.rejects(
    github.graphql("query ($q: String!) { search(query: $q) { count } }", { q: "fixture" }),
    { status: 502 },
  );
  assert.deepEqual(
    await github.rest.repos.getCollaboratorPermissionLevel({ username: "fixture" }),
    {
      data: { permission: "write" },
    },
  );
});
