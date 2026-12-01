/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as account from "../account.js";
import type * as crons from "../crons.js";
import type * as domainActions from "../domainActions.js";
import type * as domains from "../domains.js";
import type * as drafts from "../drafts.js";
import type * as fileData from "../fileData.js";
import type * as files from "../files.js";
import type * as http from "../http.js";
import type * as ingest from "../ingest.js";
import type * as lib_actionUser from "../lib/actionUser.js";
import type * as lib_auth from "../lib/auth.js";
import type * as lib_crypto from "../lib/crypto.js";
import type * as lib_domainState from "../lib/domainState.js";
import type * as lib_mail from "../lib/mail.js";
import type * as lib_password from "../lib/password.js";
import type * as lib_resend from "../lib/resend.js";
import type * as lib_resendAuth from "../lib/resendAuth.js";
import type * as lib_searchQuery from "../lib/searchQuery.js";
import type * as lib_storage from "../lib/storage.js";
import type * as mail from "../mail.js";
import type * as maintenance from "../maintenance.js";
import type * as sendActions from "../sendActions.js";
import type * as sessions from "../sessions.js";
import type * as users from "../users.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  account: typeof account;
  crons: typeof crons;
  domainActions: typeof domainActions;
  domains: typeof domains;
  drafts: typeof drafts;
  fileData: typeof fileData;
  files: typeof files;
  http: typeof http;
  ingest: typeof ingest;
  "lib/actionUser": typeof lib_actionUser;
  "lib/auth": typeof lib_auth;
  "lib/crypto": typeof lib_crypto;
  "lib/domainState": typeof lib_domainState;
  "lib/mail": typeof lib_mail;
  "lib/password": typeof lib_password;
  "lib/resend": typeof lib_resend;
  "lib/resendAuth": typeof lib_resendAuth;
  "lib/searchQuery": typeof lib_searchQuery;
  "lib/storage": typeof lib_storage;
  mail: typeof mail;
  maintenance: typeof maintenance;
  sendActions: typeof sendActions;
  sessions: typeof sessions;
  users: typeof users;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {};
