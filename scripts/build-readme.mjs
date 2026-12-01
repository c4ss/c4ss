#!/usr/bin/env node
// Rebuilds the auto-updated parts of README.md from the GitHub API.
// Zero dependencies; needs Node 20+ for global fetch.
//
//   node scripts/build-readme.mjs
//
// It rewrites whatever sits between these marker pairs in README.md:
//   <!-- recent:start --> … <!-- recent:end -->            latest commits across public repos
//   <!-- stats:<repo>:start --> … <!-- stats:<repo>:end -->  commit count for <repo>, inline
// If any API call fails, the script exits non-zero and README.md is left untouched.

import { readFile, writeFile } from "node:fs/promises";

const USER = process.env.README_USER || "c4ss";
const README = new URL("../README.md", import.meta.url);

const RECENT_TOTAL = 5; // lines in the "Latest" list
const RECENT_PER_REPO = 3; // so one busy repo doesn't crowd out the rest
const HIDE_REPOS = new Set([USER]); // the profile repo itself
const SKIP_MESSAGE = /^(merge\b|wip\b|chore: refresh readme)/i;

const headers = {
  Accept: "application/vnd.github+json",
  "X-GitHub-Api-Version": "2022-11-28",
  "User-Agent": `${USER}-profile-readme`,
  ...(process.env.GITHUB_TOKEN && { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` }),
};

async function gh(path, { allow409 = false } = {}) {
  const res = await fetch(`https://api.github.com${path}`, { headers });
  if (allow409 && res.status === 409) return { body: [], link: null }; // empty repo
  if (!res.ok) throw new Error(`GitHub API ${res.status} ${res.statusText} on ${path}`);
  return { body: await res.json(), link: res.headers.get("link") };
}

const date = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "Europe/London",
});

// First line of a commit message, trimmed and made safe for Markdown.
function headline(message) {
  const line = message.split("\n")[0].trim();
  const short = line.length > 80 ? `${line.slice(0, 77).trimEnd()}…` : line;
  return short.replace(/[\\`*_[\]<>|]/g, (c) => ({ "<": "&lt;", ">": "&gt;" })[c] ?? `\\${c}`);
}

async function commitCount(repo) {
  const { body, link } = await gh(`/repos/${USER}/${repo}/commits?per_page=1`, { allow409: true });
  const last = link?.match(/[?&]page=(\d+)>;\s*rel="last"/);
  return last ? Number(last[1]) : body.length;
}

async function recentCommits() {
  const { body: repos } = await gh(`/users/${USER}/repos?type=owner&sort=pushed&per_page=30`);
  const active = repos.filter((r) => !r.fork && !r.archived && !r.private && !HIDE_REPOS.has(r.name)).slice(0, 8);

  const perRepo = await Promise.all(
    active.map(async (repo) => {
      const { body } = await gh(`/repos/${USER}/${repo.name}/commits?author=${USER}&per_page=15`, { allow409: true });
      return body
        .filter((c) => !SKIP_MESSAGE.test(c.commit.message))
        .slice(0, RECENT_PER_REPO)
        .map((c) => ({
          repo: repo.name,
          repoUrl: repo.html_url,
          url: c.html_url,
          text: headline(c.commit.message),
          when: new Date(c.commit.author?.date ?? c.commit.committer.date),
        }));
    }),
  );

  const items = perRepo.flat().sort((a, b) => b.when - a.when).slice(0, RECENT_TOTAL);
  if (items.length === 0) return "_Nothing public pushed recently._";
  return items.map((i) => `- **[${i.repo}](${i.repoUrl})**: [${i.text}](${i.url}) · ${date.format(i.when)}`).join("\n");
}

function inject(md, name, content, { inline = false } = {}) {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(<!-- ${esc}:start -->)[\\s\\S]*?(<!-- ${esc}:end -->)`);
  if (!re.test(md)) throw new Error(`Marker "${name}" not found in README.md`);
  return md.replace(re, (_, open, close) => (inline ? `${open}${content}${close}` : `${open}\n${content}\n${close}`));
}

let md = await readFile(README, "utf8");
const before = md;

const statRepos = [...md.matchAll(/<!-- stats:([\w.-]+):start -->/g)].map((m) => m[1]);
for (const repo of statRepos) {
  const n = await commitCount(repo);
  md = inject(md, `stats:${repo}`, `${n.toLocaleString("en-GB")} commits`, { inline: true });
}
md = inject(md, "recent", await recentCommits());

if (md === before) {
  console.log("README.md unchanged");
} else {
  await writeFile(README, md);
  console.log("README.md updated");
}
