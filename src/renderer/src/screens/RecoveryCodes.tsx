import { useState } from "react";
import { Button } from "../ui/kit";
import { AuthFrame, Steps } from "./AuthFrame";

export function RecoveryCodes({ codes, done }: { codes: string[]; done: () => void }) {
  const [saved, setSaved] = useState(false);
  const [say, setSay] = useState("Codes not saved yet");
  const text = codes.join("\n");

  function copy() {
    window.echo.copy(text);
    setSay("Copied 8 codes to the clipboard");
  }
  function save() {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([`EchoMail recovery codes\nEach code resets your password once.\n\n${text}\n`], { type: "text/plain" }));
    a.download = "echomail-recovery-codes.txt";
    a.click();
    URL.revokeObjectURL(a.href);
    setSay("Saved as a file");
  }

  return (
    <AuthFrame mode="Setup" say={say} hints={[[["Ctrl", "C"], "copy"]]}>
      <Steps steps={["Connect Resend", "Username", "Recovery codes"]} current={2} />
      <div>
        <h2 className="m-0 text-[24px] leading-[30px] font-semibold tracking-[-0.02em]">Keep these eight codes</h2>
        <p className="mt-2 text-[13px] leading-[20px] text-ink-soft">
          Each code resets your password once, even if you lose your Resend account. This is the only time they are shown.
        </p>
      </div>
      <div className="codes" style={{ gridTemplateColumns: "repeat(2, minmax(0, 1fr))" }} data-selectable>
        {codes.map((c, i) => (
          <div key={c} className="code">
            <span>{String(i + 1).padStart(2, "0")}</span>
            {c}
          </div>
        ))}
      </div>
      <div className="flex gap-2">
        <Button className="flex-1" onClick={copy}>
          Copy all
        </Button>
        <Button className="flex-1" onClick={save}>
          Save as file
        </Button>
      </div>
      <label className="flex cursor-pointer items-center gap-3 text-[13px]">
        <input type="checkbox" className="size-4 accent-[var(--ink)]" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
        I saved them somewhere safe
      </label>
      <Button variant="primary" size="lg" block keys={["↵"]} disabled={!saved} onClick={done}>
        Open my inbox
      </Button>
    </AuthFrame>
  );
}
