export function authorizePage(error?: string, hidden: Record<string, string> = {}): string {
  const err = error
    ? `<p class="err">${escapeHtml(error)}</p>`
    : "";
  const hiddenInputs = Object.entries(hidden)
    .filter(([, value]) => value)
    .map(
      ([name, value]) =>
        `<input type="hidden" name="${escapeHtml(name)}" value="${escapeHtml(value)}"/>`,
    )
    .join("\n    ");
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8"/>
  <meta name="viewport" content="width=device-width, initial-scale=1"/>
  <title>ai-bridge — Authorize ChatGPT</title>
  <style>
    body { font-family: Segoe UI, system-ui, sans-serif; max-width: 32rem; margin: 3rem auto; padding: 0 1rem; color: #111; }
    input, button { font: inherit; padding: .5rem .7rem; width: 100%; box-sizing: border-box; }
    button { margin-top: .8rem; background: #111; color: #fff; border: 0; cursor: pointer; }
    .err { color: #a40000; }
    .hint { color: #555; font-size: .9rem; }
  </style>
</head>
<body>
  <h1>Authorize ChatGPT</h1>
  <p>Paste the <code>AI_BRIDGE_TOKEN</code> from the machine running <code>ai-bridge serve</code>. ChatGPT cannot send a raw API key; this OAuth step is how it obtains a bearer token.</p>
  ${err}
  <form method="post">
    ${hiddenInputs}
    <label>Bridge token<br/><input type="password" name="token" autocomplete="off" required/></label>
    <button type="submit">Allow ChatGPT</button>
  </form>
  <p class="hint">This page is only on your tunnel/localhost. Do not share the token.</p>
</body>
</html>`;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
