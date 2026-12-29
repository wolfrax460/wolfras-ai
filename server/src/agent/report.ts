/** Every failure says what, the raw text, why, whose side it is on, what to do and what happened next. */
export interface Cause {
  why: string;
  side: string;
  fix: string;
}

const CAUSES: [RegExp, Cause][] = [
  [/HYPERV_NOT_INSTALLED|virtuali[sz]ation/i, { why: 'Virtualization is off, so WSL cannot start.', side: 'This computer\'s setup.', fix: 'Turn on virtualization in the BIOS, then run `wsl --install --no-distribution` as administrator and restart.' }],
  [/WSL_E_|REGDB_E_CLASSNOTREG|wsl\.exe ENOENT|optional component/i, { why: 'WSL is missing, old or not ready.', side: 'This computer\'s setup.', fix: 'Run `wsl --update` and `wsl --status`. If WSL is missing: `wsl --install --no-distribution`, then restart.' }],
  [/No space left/i, { why: 'The disk is full.', side: 'This computer\'s setup.', fix: 'Free some space, or move the working folder to another drive.' }],
  [/Temporary failure in name resolution|Could not resolve|Network is unreachable|temporary error \(try again later\)/i, { why: 'There is no network or name lookup inside Linux.', side: 'This computer\'s network.', fix: 'Check the connection, then run `wsl --shutdown` and try again.' }],
  [/Permission denied|Operation not permitted|are you root|Unable to lock database/i, { why: 'The command needs root, or the file is not yours.', side: 'A limit on the agent: it runs without root unless you approve it.', fix: 'Start the command with `sudo`, or tick "root" in the Terminal tab.' }],
  [/(command )?not found|is not recognized as/i, { why: 'That program is not installed in this shell.', side: 'This shell\'s setup.', fix: 'Install it: `sudo apk add <name>` in the sandbox, `sudo apt install <name>` in Ubuntu or Kali.' }],
];

export const causeOf = (raw: string): Cause | null => CAUSES.find(([pattern]) => pattern.test(raw))?.[1] ?? null;

const UNKNOWN: Cause = {
  why: 'Not known from this output.',
  side: 'Not known yet.',
  fix: 'Read the raw error above. It is everything the system said.',
};

export function report(what: string, raw: string, next: string, cause: Cause = causeOf(raw) ?? UNKNOWN): string {
  return [
    `FAILED: ${what}`,
    `Raw error:\n\`\`\`\n${raw.replace(/\0/g, '').trim() || '(the system printed nothing)'}\n\`\`\``,
    `Why: ${cause.why}`,
    `Whose side: ${cause.side}`,
    `What to do: ${cause.fix}`,
    `What happened next: ${next}`,
  ].join('\n');
}

export const REPORT_RULE =
  'When anything fails (a tool, command, mount or install), never move on after a bare status line. Tell the user: 1) WHAT failed, the exact tool or command; 2) THE RAW ERROR, word for word in a code block; 3) WHY, one line; 4) WHOSE SIDE: their setup, a limit on you, or the sandbox; 5) WHAT TO DO, ideally a command to copy; 6) WHAT YOU DID NEXT and whether it worked.';
