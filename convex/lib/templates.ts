// {{variables}} in templates and snippets.
export type TemplateVars = { firstName?: string; name?: string; email?: string; myName?: string; myEmail?: string; date?: string };

export function fillTemplate(text: string, vars: TemplateVars): string {
  return text.replace(/\{\{\s*(\w+)\s*\}\}/g, (m, k: string) => {
    const v = vars[k as keyof TemplateVars];
    return v === undefined || v === "" ? (k === "firstName" ? "there" : m) : v;
  });
}

export function firstNameOf(name: string | undefined, email: string | undefined): string | undefined {
  const n = name?.trim().replace(/^"|"$/g, "");
  if (n) return n.includes(",") ? n.split(",")[1]?.trim().split(/\s+/)[0] : n.split(/\s+/)[0];
  const local = email?.split("@")[0];
  if (!local || /^(info|hello|team|support|no-?reply|admin|contact)$/i.test(local)) return undefined;
  const w = local.split(/[._-]/)[0];
  return w ? w[0].toUpperCase() + w.slice(1) : undefined;
}

export const SIGNATURE_MARK = "\n\n-- \n";

/** Swaps the signature block in a body (keeps any quoted text after it). */
export function withSignature(body: string, oldSig: string | undefined, newSig: string | undefined): string {
  let out = body;
  if (oldSig) out = out.replace(SIGNATURE_MARK + oldSig, "");
  if (!newSig) return out;
  const quoteAt = out.search(/\n\n(On .{4,200} wrote:\n|---------- Forwarded message)/);
  if (quoteAt >= 0) return out.slice(0, quoteAt) + SIGNATURE_MARK + newSig + out.slice(quoteAt);
  return out.replace(/\s*$/, "") + SIGNATURE_MARK + newSig;
}
