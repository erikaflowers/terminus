// Hide things that look like credentials before any text leaves the host.
// Transcripts can hold keys an agent printed by mistake; the web view must never repeat them.

const PATTERNS: RegExp[] = [
  /\bsk-(?:ant-)?[A-Za-z0-9_-]{16,}/g,          // Anthropic / OpenAI style
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,               // GitHub tokens
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,             // Slack
  /\bAKIA[0-9A-Z]{16}\b/g,                       // AWS access key id
  /\bAIza[0-9A-Za-z_-]{30,}/g,                   // Google API key
  /\b\d{8,10}:[A-Za-z0-9_-]{30,}\b/g,            // Telegram bot token
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, // JWT
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /\b(Bearer|Basic)\s+[A-Za-z0-9._~+\/=-]{16,}/gi,
];
// KEY=value / "token": "value" shapes, keeping the key name.
const ASSIGN = /\b([A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|PWD|CREDENTIAL|AUTH)[A-Z0-9_]*)(\s*[=:]\s*["']?)([^\s"'`,;]{8,})/gi;

export function redact(s: string): string {
  if (!s) return s;
  let out = s;
  for (const re of PATTERNS) out = out.replace(re, '[hidden]');
  out = out.replace(ASSIGN, (_m, k, sep) => `${k}${sep}[hidden]`);
  return out;
}
