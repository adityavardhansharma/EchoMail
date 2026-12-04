// What happened to mail you sent, in words a person can act on. Opens and clicks are never tracked for 1:1 mail.

export type DeliveryStatus = "delivered" | "bounced" | "complained";

/** Later events win, except that a bounce or complaint is never overwritten by a delivery report. */
export function nextStatus(current: string | undefined, incoming: DeliveryStatus): DeliveryStatus | null {
  if (!current) return incoming;
  if (current === incoming) return null;
  if (incoming === "delivered") return null;
  return incoming;
}

/** Resend's bounce (SES-style type + subType) as one plain sentence, and whether trying again later can help. */
export function bounceReason(b: { type?: string; subType?: string; message?: string } | undefined): { reason: string; temporary: boolean } {
  const type = (b?.type ?? "").toLowerCase();
  const sub = (b?.subType ?? "").toLowerCase().replace(/[\s_-]/g, "");
  const temporary = /transient|temporary|soft/.test(type);
  if (sub === "suppressed" || sub === "onaccountsuppressionlist")
    return { reason: "Resend won't send to this address any more because it bounced before.", temporary: false };
  if (sub === "noemail" || sub === "general" && !temporary && /does not exist|unknown|no such|invalid|not found|user unknown/i.test(b?.message ?? ""))
    return { reason: "The address doesn't exist. Check it for a typo.", temporary: false };
  if (sub === "mailboxfull") return { reason: "Their mailbox is full. Try again in a day or two.", temporary: true };
  if (sub === "messagetoolarge") return { reason: "The message is too large for their server. Send the files as a link, or fewer at a time.", temporary: false };
  if (sub === "contentrejected") return { reason: "Their server refused the content. It may have looked like spam.", temporary: false };
  if (sub === "attachmentrejected") return { reason: "Their server refused one of the attachments.", temporary: false };
  if (temporary) return { reason: "Their server couldn't take it right now, and Resend stopped retrying. Sending again later usually works.", temporary: true };
  if (/does not exist|unknown user|no such user|user unknown|invalid recipient|recipient not found|mailbox unavailable/i.test(b?.message ?? ""))
    return { reason: "The address doesn't exist. Check it for a typo.", temporary: false };
  return { reason: "Their server refused it.", temporary: false };
}
