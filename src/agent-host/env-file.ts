// The owner's `~/.config/riffbook/.env`: `NAME=value` lines, as in the voice loop spike's
// `.env.local`, so that file can be copied across.

/**
 * The variables in a `.env` file's text. Blank lines and `#` comments are skipped; `export `
 * before a name is allowed; a value may be wrapped in single or double quotes; a later line wins.
 */
export function parseEnvFile(text: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    let value = match[2]!;
    const quoted = /^(["'])(.*)\1(?:\s+#.*)?$/.exec(value);
    if (quoted) value = quoted[2]!;
    else value = value.replace(/\s+#.*$/, "").trim();
    values[match[1]!] = value;
  }
  return values;
}
