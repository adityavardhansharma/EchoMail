/** A file name that works on every platform: no path separators, no reserved characters, not too long. */
export function safeFileName(name: string, ext: string): string {
  const base =
    name
      .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 120)
      .replace(/^\.+/, "")
      .trim() || "Email";
  return `${base}.${ext}`;
}
