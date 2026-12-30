// The repo of interest: facts that come from the repo itself (git, GitHub, its files, its card),
// so they read the same whichever agent or folder is working in it.
//
// Secrets: .env files are only ever read through `grep -o` for key NAMES (the values never enter
// this process). From supabase/.temp only `project-ref` is read. Nothing else that could hold a
// credential is opened.

import { execFile, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync, realpathSync } from 'node:fs';
import { join, dirname, basename, relative, resolve, sep } from 'node:path';
import { homedir } from 'node:os';

const HOME = homedir();
export const PROJECTS = process.env.TERMINUS_PROJECTS_DIR ?? join(HOME, 'claude projects');
const CARDS = join(PROJECTS, 'Matilda', 'projects');
const GH = ['/opt/homebrew/bin/gh', '/usr/local/bin/gh'].find(existsSync) ?? 'gh';

const tidy = (p: string) => p.replace(HOME, '~');
function git(dir: string, args: string[]): string {
  const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', timeout: 4000 });
  return r.status === 0 ? r.stdout.trim() : '';
}
const ghCall = (args: string[]): Promise<string> => new Promise((res) =>
  execFile(GH, args, { timeout: 15000, maxBuffer: 4 << 20 }, (err, out) => res(err ? '' : String(out))));

/** "~/claude projects/<name>/..." or absolute path → the top folder under the projects dir. */
export function projectDirOf(p: string): string | null {
  const abs = p.startsWith('~') ? HOME + p.slice(1) : p.replace(/^\$HOME/, HOME);
  const rel = relative(PROJECTS, resolve(abs));
  if (!rel || rel.startsWith('..') || rel.startsWith(sep)) return null;
  const top = rel.split(sep)[0];
  return top && !top.startsWith('.') ? join(PROJECTS, top) : null;
}

// ── Services, from the repo's own files ──────────────────────────────────────
export interface Service { id: string; name: string; detail?: string; url?: string; evidence: string }

const PROVIDERS: Record<string, { name: string; console: string; status?: string }> = {
  github: { name: 'GitHub', console: 'https://github.com', status: 'https://www.githubstatus.com/api/v2/status.json' },
  netlify: { name: 'Netlify', console: 'https://app.netlify.com', status: 'https://www.netlifystatus.com/api/v2/status.json' },
  supabase: { name: 'Supabase', console: 'https://supabase.com/dashboard/projects', status: 'https://status.supabase.com/api/v2/status.json' },
  railway: { name: 'Railway', console: 'https://railway.com/dashboard' },
  cloudflare: { name: 'Cloudflare', console: 'https://dash.cloudflare.com', status: 'https://www.cloudflarestatus.com/api/v2/status.json' },
  gcloud: { name: 'Google Cloud', console: 'https://console.cloud.google.com' },
  vercel: { name: 'Vercel', console: 'https://vercel.com/dashboard', status: 'https://www.vercel-status.com/api/v2/status.json' },
  pages: { name: 'GitHub Pages', console: 'https://github.com' },
  anthropic: { name: 'Anthropic API', console: 'https://console.anthropic.com', status: 'https://status.claude.com/api/v2/status.json' },
  openai: { name: 'OpenAI API', console: 'https://platform.openai.com', status: 'https://status.openai.com/api/v2/status.json' },
  stripe: { name: 'Stripe', console: 'https://dashboard.stripe.com' },
  resend: { name: 'Resend', console: 'https://resend.com' },
};

function envKeyNames(dir: string): string[] {
  const out: string[] = [];
  for (const f of ['.env', '.env.local', '.env.production']) {
    const p = join(dir, f);
    if (!existsSync(p)) continue;
    // Key names only. grep prints "NAME=" and never the value.
    const r = spawnSync('/usr/bin/grep', ['-o', '^[A-Za-z_][A-Za-z0-9_]*=', p], { encoding: 'utf8', timeout: 2000 });
    for (const l of (r.stdout || '').split('\n')) if (l) out.push(l.slice(0, -1));
  }
  return [...new Set(out)];
}

function readSmall(p: string, max = 4096): string {
  try { if (statSync(p).size > max) return ''; return readFileSync(p, 'utf8'); } catch { return ''; }
}

export function detectServices(dir: string, slug?: string): Service[] {
  const s: Service[] = [];
  const add = (id: string, evidence: string, detail?: string, url?: string) => {
    if (s.some((x) => x.id === id)) { const x = s.find((y) => y.id === id)!; if (!x.evidence.includes(evidence)) x.evidence += `, ${evidence}`; if (detail && !x.detail) x.detail = detail; if (url && !x.url) x.url = url; return; }
    s.push({ id, name: PROVIDERS[id].name, detail, url: url ?? PROVIDERS[id].console, evidence });
  };
  const has = (f: string) => existsSync(join(dir, f));
  if (slug) add('github', 'git remote', slug, `https://github.com/${slug}`);
  if (has('.github/workflows')) add('github', 'Actions workflows');
  if (has('CNAME')) add('pages', 'CNAME', readSmall(join(dir, 'CNAME'), 256).trim() || undefined, slug ? `https://github.com/${slug}/settings/pages` : undefined);
  if (has('netlify.toml')) add('netlify', 'netlify.toml');
  if (has('.netlify/state.json')) add('netlify', '.netlify (linked)');
  if (has('supabase')) {
    const ref = readSmall(join(dir, 'supabase/.temp/project-ref'), 64).trim();
    add('supabase', ref ? 'supabase/ (linked)' : 'supabase/', ref || undefined, /^[a-z0-9]{10,30}$/.test(ref) ? `https://supabase.com/dashboard/project/${ref}` : undefined);
  }
  if (has('railway.json') || has('railway.toml') || has('.railway')) add('railway', 'railway config');
  for (const f of ['wrangler.toml', 'wrangler.json', 'wrangler.jsonc']) if (has(f)) {
    const name = readSmall(join(dir, f)).match(/^\s*"?name"?\s*[=:]\s*"([^"]+)"/m)?.[1];
    add('cloudflare', f, name);
  }
  if (has('vercel.json') || has('.vercel/project.json')) add('vercel', 'vercel config');
  if (has('app.yaml') || has('firebase.json') || has('.firebaserc') || has('cloudbuild.yaml')) {
    const proj = readSmall(join(dir, '.firebaserc')).match(/"default"\s*:\s*"([^"]+)"/)?.[1];
    add('gcloud', ['app.yaml', 'firebase.json', '.firebaserc', 'cloudbuild.yaml'].filter(has).join(', '), proj, proj ? `https://console.cloud.google.com/home/dashboard?project=${proj}` : undefined);
  }
  const keys = envKeyNames(dir);
  const k = (re: RegExp) => keys.filter((x) => re.test(x));
  const envHit = (id: string, re: RegExp) => { const m = k(re); if (m.length) add(id, `.env: ${m.slice(0, 3).join(', ')}${m.length > 3 ? '…' : ''}`); };
  envHit('supabase', /SUPABASE/);
  envHit('netlify', /^NETLIFY/);
  envHit('railway', /^RAILWAY/);
  envHit('cloudflare', /^(CLOUDFLARE|CF_)/);
  envHit('gcloud', /^(GOOGLE|GCP|GCLOUD|FIREBASE)/);
  envHit('anthropic', /^ANTHROPIC/);
  envHit('openai', /^OPENAI/);
  envHit('stripe', /^STRIPE/);
  envHit('resend', /^RESEND/);
  return s;
}

// ── Provider status pages (public, no account needed) ────────────────────────
export const providerStatus: Record<string, { indicator: string; description: string; at: string }> = {};
export async function refreshProviderStatus() {
  await Promise.all(Object.entries(PROVIDERS).filter(([, p]) => p.status).map(async ([id, p]) => {
    try {
      const r = await fetch(p.status!, { signal: AbortSignal.timeout(8000), headers: { 'User-Agent': 'terminusd' } });
      const d: any = await r.json();
      providerStatus[id] = { indicator: String(d.status?.indicator ?? 'unknown'), description: String(d.status?.description ?? ''), at: new Date().toISOString() };
    } catch { providerStatus[id] = { indicator: 'unknown', description: 'Status page unreachable', at: new Date().toISOString() }; }
  }));
}

// ── Project cards ────────────────────────────────────────────────────────────
export interface Card { name: string; title: string; state?: string; inbox: string[]; log: string[] }
let cardCache: { at: number; bySlug: Map<string, Card> } = { at: 0, bySlug: new Map() };
function cards(): Map<string, Card> {
  if (Date.now() - cardCache.at < 30000) return cardCache.bySlug;
  const by = new Map<string, Card>();
  try {
    for (const f of readdirSync(CARDS)) {
      if (!f.endsWith('.md') || f === 'README.md') continue;
      const txt = readSmall(join(CARDS, f), 256 * 1024);
      const fm = txt.match(/^---\n([\s\S]*?)\n---/)?.[1] ?? '';
      const repos = (fm.match(/^repos:\s*\[(.*)\]/m)?.[1] ?? '').split(',').map((x) => x.trim()).filter(Boolean);
      if (!repos.length) continue;
      const section = (h: string) => (txt.split(new RegExp(`^## ${h}\\s*$`, 'm'))[1] ?? '').split(/^## /m)[0];
      const card: Card = {
        name: f.slice(0, -3),
        title: fm.match(/^title:\s*(.*)$/m)?.[1]?.trim() ?? f.slice(0, -3),
        state: fm.match(/^state:\s*(.*)$/m)?.[1]?.trim(),
        inbox: section('Inbox').split('\n').filter((l) => /^- \[ \]/.test(l)).map((l) => l.replace(/^- \[ \]\s*/, '')).slice(0, 5),
        log: section('Log').split('\n').filter((l) => l.startsWith('- ')).map((l) => l.slice(2)).slice(0, 3),
      };
      for (const r of repos) by.set(r.toLowerCase(), card);
    }
  } catch { /* no cards */ }
  cardCache = { at: Date.now(), bySlug: by };
  return by;
}

// ── Repo info ────────────────────────────────────────────────────────────────
export interface RepoInfo {
  dir: string; name: string; path: string; worktreeOf?: string; branch?: string; slug?: string;
  project: string; // scratchpad key: the main checkout's folder name, lower-cased (pad.ts)
  dirty: number; ahead?: number; behind?: number;
  commits: { hash: string; subject: string; author: string; agent?: string; when: string }[];
  docs: string[]; services: Service[]; card?: Card;
  prs?: { number: number; title: string; url: string; branch: string }[];
  ci?: { name: string; status: string; conclusion: string; url: string; when: string };
}

const infoCache = new Map<string, { at: number; info: RepoInfo }>();
const ghCache = new Map<string, { at: number; prs?: RepoInfo['prs']; ci?: RepoInfo['ci'] }>();

function slugOf(dir: string): string | undefined {
  const url = git(dir, ['remote', 'get-url', 'origin']);
  return url.match(/github\.com[:/]([^/]+\/[^/.]+?)(?:\.git)?$/)?.[1];
}

function docsOf(dir: string): string[] {
  const out: string[] = [];
  for (const f of ['CLAUDE.md', 'README.md', 'PRD.md', 'PLAN.md', 'MANIFEST.md', 'ROADMAP.md']) if (existsSync(join(dir, f))) out.push(f);
  const walk = (d: string, depth: number) => {
    let ents: any[] = [];
    try { ents = readdirSync(join(dir, d), { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (e.name.startsWith('.') || e.name === 'node_modules') continue;
      const rel = d ? `${d}/${e.name}` : e.name;
      if (e.isDirectory() && depth < 2) walk(rel, depth + 1);
      else if (e.isFile() && e.name.endsWith('.md')) out.push(rel);
    }
  };
  walk('docs', 0);
  const mt = (f: string) => { try { return statSync(join(dir, f)).mtimeMs; } catch { return 0; } };
  const top = out.slice(0, 6);
  const rest = out.slice(top.length).filter((f) => f.startsWith('docs/')).sort((a, b) => mt(b) - mt(a)).slice(0, 10);
  return [...new Set([...top, ...rest])];
}

export function repoInfo(dir: string): RepoInfo | null {
  const hit = infoCache.get(dir);
  if (hit && Date.now() - hit.at < 15000) return withGh(hit.info);
  if (!existsSync(dir)) return null;
  const top = git(dir, ['rev-parse', '--show-toplevel']);
  if (!top) return null;
  const common = git(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  const mainDir = common.endsWith('/.git') ? dirname(common) : top;
  const slug = slugOf(dir);
  const ab = git(dir, ['rev-list', '--left-right', '--count', '@{upstream}...HEAD']).split(/\s+/);
  const commits = git(dir, ['log', '-8', '--format=%h%x1f%s%x1f%an%x1f%cI%x1f%b%x1e']).split('\x1e').map((r) => r.trim()).filter(Boolean).map((r) => {
    const [hash, subject, author, when, body] = r.split('\x1f');
    const agent = body?.match(/Co-Authored-By:\s*([A-Z][a-z]+)(?:\s*\(([^)]+)\))?\s*\(Claude\)/i)?.[1] ?? body?.match(/Co-Authored-By:\s*([A-Z][a-z]+)\s*\(Claude\)/)?.[1];
    return { hash, subject, author, agent, when };
  });
  const info: RepoInfo = {
    dir, name: basename(top), path: tidy(top),
    worktreeOf: mainDir !== top ? basename(mainDir) : undefined,
    project: basename(mainDir).toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[^a-z0-9]+/, ''),
    branch: git(dir, ['branch', '--show-current']) || git(dir, ['rev-parse', '--short', 'HEAD']),
    slug,
    dirty: git(dir, ['status', '--porcelain']).split('\n').filter(Boolean).length,
    ahead: ab.length === 2 ? Number(ab[1]) : undefined, behind: ab.length === 2 ? Number(ab[0]) : undefined,
    commits, docs: docsOf(top), services: detectServices(top, slug),
    card: slug ? cards().get(slug.toLowerCase()) : undefined,
  };
  infoCache.set(dir, { at: Date.now(), info });
  return withGh(info);
}

function withGh(info: RepoInfo): RepoInfo {
  if (!info.slug) return info;
  const g = ghCache.get(info.slug);
  if (!g || Date.now() - g.at > 120000) refreshGh(info.slug);
  return g ? { ...info, prs: g.prs, ci: g.ci } : info;
}
const ghInflight = new Set<string>();
async function refreshGh(slug: string) {
  if (ghInflight.has(slug)) return;
  ghInflight.add(slug);
  try {
    const prev = ghCache.get(slug);
    ghCache.set(slug, { ...(prev ?? {}), at: Date.now() });
    const [prs, runs] = await Promise.all([
      ghCall(['pr', 'list', '-R', slug, '--state', 'open', '-L', '8', '--json', 'number,title,url,headRefName']),
      ghCall(['run', 'list', '-R', slug, '-L', '1', '--json', 'workflowName,status,conclusion,url,createdAt']),
    ]);
    const p = prs ? JSON.parse(prs).map((x: any) => ({ number: x.number, title: x.title, url: x.url, branch: x.headRefName })) : prev?.prs;
    const r = runs ? JSON.parse(runs)[0] : undefined;
    ghCache.set(slug, { at: Date.now(), prs: p, ci: r ? { name: r.workflowName, status: r.status, conclusion: r.conclusion, url: r.url, when: r.createdAt } : prev?.ci });
  } catch { /* keep what we had */ }
  finally { ghInflight.delete(slug); }
}

/** A Markdown file from a repo, for the in-app viewer. Only .md, only inside the repo, never dotfiles. */
export function readDoc(dir: string, rel: string): string | null {
  if (!rel.endsWith('.md') || rel.split('/').some((p) => p.startsWith('.') || p === '..' || p === 'node_modules')) return null;
  try {
    const root = realpathSync(dir);
    const full = realpathSync(join(root, rel));
    if (!full.startsWith(root + sep)) return null;
    if (statSync(full).size > 512 * 1024) return null;
    return readFileSync(full, 'utf8');
  } catch { return null; }
}
