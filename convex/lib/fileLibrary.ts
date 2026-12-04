// Pure helpers for the Files library, shared by Convex and the app.
import type { Id } from "../_generated/dataModel";

export type FileKind = "document" | "sheet" | "slides" | "image" | "archive" | "other";
export const FILE_KINDS: FileKind[] = ["document", "sheet", "slides", "image", "archive", "other"];

const EXT: Record<string, FileKind> = {
  pdf: "document", doc: "document", docx: "document", odt: "document", rtf: "document", txt: "document", md: "document", pages: "document",
  xls: "sheet", xlsx: "sheet", ods: "sheet", csv: "sheet", tsv: "sheet", numbers: "sheet",
  ppt: "slides", pptx: "slides", odp: "slides", key: "slides",
  png: "image", jpg: "image", jpeg: "image", gif: "image", webp: "image", heic: "image", svg: "image", tif: "image", tiff: "image", bmp: "image",
  zip: "archive", rar: "archive", "7z": "archive", tar: "archive", gz: "archive", tgz: "archive",
};

export function fileKind(filename: string, contentType: string): FileKind {
  const ext = filename.toLowerCase().split(".").pop() ?? "";
  if (EXT[ext]) return EXT[ext];
  const t = contentType.toLowerCase();
  if (t.startsWith("image/")) return "image";
  if (t.includes("pdf") || t.includes("word") || t.startsWith("text/")) return "document";
  if (t.includes("sheet") || t.includes("excel") || t.includes("csv")) return "sheet";
  if (t.includes("presentation") || t.includes("powerpoint") || t.includes("keynote")) return "slides";
  if (t.includes("zip") || t.includes("compressed") || t.includes("tar")) return "archive";
  return "other";
}

/** Logos, spacers and Outlook's image001.png: images nobody goes looking for. */
export function isClutter(filename: string, contentType: string, size: number): boolean {
  if (fileKind(filename, contentType) !== "image") return false;
  if (size < 3_000) return true;
  return /^(image\d{3}|outlook-[\w-]+|logo|signature|sig|spacer|pixel|banner|facebook|twitter|linkedin|instagram|icon)[\w-]*\.(png|jpe?g|gif)$/i.test(filename);
}

/** "Services-Agreement-v3.docx" and "Services Agreement (final).docx" are versions of one file. */
export function familyOf(filename: string): string {
  const dot = filename.lastIndexOf(".");
  const stem = dot > 0 ? filename.slice(0, dot) : filename;
  const ext = dot > 0 ? filename.slice(dot + 1).toLowerCase() : "";
  const core = stem
    .toLowerCase()
    .replace(/[._-]+/g, " ")
    .replace(/\(\d+\)|\[\d+\]/g, " ")
    .replace(/[()[\]{}]/g, " ")
    .replace(/\b(v|ver|version|rev|revision|r)\s*\d+(\s\d+)*\b/g, " ")
    .replace(/\b(final|draft|copy|updated|latest|new|clean|redline[sd]?|signed)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return `${core}.${ext}`;
}

export type FileRow = {
  id: Id<"attachments">;
  filename: string;
  contentType: string;
  size: number;
  kind: FileKind;
  date: number;
  threadId: Id<"threads">;
  messageId: Id<"messages">;
  subject: string;
  from: { name?: string; address: string };
  direction: "in" | "out";
  copies: number; // the same file (name + size) arrived this many times
  versions: number; // distinct files in its version family
  superseded: boolean; // a newer version exists
};

/** Newest first. Pure, for tests. */
export function collapse(rows: Omit<FileRow, "copies" | "versions" | "superseded">[]): FileRow[] {
  const sorted = [...rows].sort((a, b) => b.date - a.date);
  const same = new Map<string, FileRow>();
  const out: FileRow[] = [];
  for (const r of sorted) {
    const key = `${r.filename.toLowerCase()}|${r.size}`;
    const hit = same.get(key);
    if (hit) {
      hit.copies++;
      continue;
    }
    const row: FileRow = { ...r, copies: 1, versions: 1, superseded: false };
    same.set(key, row);
    out.push(row);
  }
  const families = new Map<string, FileRow[]>();
  for (const r of out) {
    const f = familyOf(r.filename);
    families.set(f, [...(families.get(f) ?? []), r]);
  }
  for (const fam of families.values()) {
    if (fam.length < 2) continue;
    fam.forEach((r, i) => {
      r.versions = fam.length;
      r.superseded = i > 0; // newest first
    });
  }
  return out;
}
