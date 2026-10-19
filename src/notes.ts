// Release notes as the app shows them: only what changed. GitHub's generated notes
// add a "What's Changed" heading, "by @user in <pull request link>", a "Full
// Changelog" link and Markdown marks; none of it means anything to a user.
export function cleanNotes(body: string, lines = 8): string {
  const kept = body
    .split(/\r?\n/)
    .map((line) =>
      line
        .replace(/^#+\s*/, "")
        .replace(/\s+by @[\w-]+(\s+in\s+\S+)?\s*$/i, "")
        .replace(/https?:\/\/\S+/g, "")
        .replace(/\*\*|__|`/g, "")
        .replace(/^\s*[*+]\s+/, "- ")
        // Commit prefixes such as "feat:" or "fix(popup):".
        .replace(/^(- )?\w+(\([^)]*\))?!?:\s+/, "$1")
        .trimEnd(),
    )
    .filter((line) => line.trim() && !/^(what'?s changed|full changelog|new contributors)\b/i.test(line.trim()))
    .filter((line) => !/^[-\s]*[:.]?\s*$/.test(line));
  return kept.slice(0, lines).join("\n") + (kept.length > lines ? "\n…" : "");
}
