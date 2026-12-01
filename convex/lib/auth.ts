// Session checks for public queries and mutations.
import { ConvexError } from "convex/values";
import type { Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { userFromSession } from "../sessions";

/** The signed-in user's id, or a ConvexError the app turns into "sign in again". */
export async function requireUser(ctx: QueryCtx, sessionToken: string): Promise<Id<"users">> {
  const found = await userFromSession(ctx, sessionToken);
  if (!found) throw new ConvexError({ code: "signed_out", message: "You're signed out. Sign in again." });
  return found.user._id;
}

/** For reactive queries: null instead of throwing, so a signed-out window just renders nothing. */
export async function maybeUser(ctx: QueryCtx, sessionToken: string | undefined): Promise<Id<"users"> | null> {
  const found = await userFromSession(ctx, sessionToken);
  return found ? found.user._id : null;
}

export function fail(message: string, code = "invalid"): never {
  throw new ConvexError({ code, message });
}
