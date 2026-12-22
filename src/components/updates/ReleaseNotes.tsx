/** Release notes come as Markdown from GitHub; shown as plain readable text. */
export function plainNotes(markdown: string): string {
  return markdown
    .replace(/\r/g, "")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*[-*]\s+/gm, "• ")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/`(.+?)`/g, "$1")
    .replace(/\[(.+?)\]\(.+?\)/g, "$1")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function ReleaseNotes({ notes }: { notes: string }) {
  const text = plainNotes(notes);
  if (!text) return null;
  return (
    <div
      tabIndex={0}
      className="max-h-40 overflow-y-auto whitespace-pre-line text-[13px] leading-relaxed text-text-secondary"
    >
      {text}
    </div>
  );
}
