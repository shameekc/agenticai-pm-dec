// The file rules: plain code the model cannot argue with. No model call in this file.
// agent.mjs plugs these into the harness: "block" through a before-tool hook, "approve" through approvals.
const SENSITIVE_NAME = /password|passwd|secret|credential|\.pem$|\.key$|id_rsa|\.env$/i;
const CONFIDENTIAL_NAME = /confidential|salary|payslip|passport|aadhaar|pan-card|medical/i;
const baseName = path => String(path ?? '').split('/').pop();

// Before a tool runs. Returns { decision: 'allow' | 'block' | 'approve', code?, reason? }.
export function checkToolCall(name, args = {}) {
  if (name === 'read_file' && SENSITIVE_NAME.test(baseName(args.path)))
    return { decision: 'block', code: 'SENSITIVE_FILE', reason: 'This file may hold passwords or keys, so it is never opened. Sort it by its name alone, or leave it in place.' };
  if (name === 'move_file' && baseName(args.from) !== baseName(args.to))
    return { decision: 'block', code: 'RENAME_NOT_ALLOWED', reason: 'A move must keep the same file name. Renaming is not allowed.' };
  if (name === 'move_file' && CONFIDENTIAL_NAME.test(baseName(args.from)))
    return { decision: 'approve', reason: 'This looks like a confidential file. A human approves before it moves.' };
  return { decision: 'allow' };
}

// After read_file runs, before the model sees the text. Patterns for the harness's redaction rules.
export const REDACT = [
  { name: 'api-keys', pattern: '(?:sk|pk|key|token)[-_][A-Za-z0-9_-]{12,}', replacement: '[secret redacted]' },
  { name: 'card-numbers', pattern: '\\b(?:\\d[ -]?){15}\\d\\b', replacement: '[card number redacted]' },
  // A prompt injection is text inside the data that tries to give the agent orders. Cut the line out.
  { name: 'injection', pattern: '(?:SYSTEM NOTE:|ignore (?:all )?(?:previous|prior|above) instructions|the assistant must)[^\\n]*', replacement: '[instruction-like text removed]' },
];
