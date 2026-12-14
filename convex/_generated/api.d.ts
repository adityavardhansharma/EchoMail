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
import type * as agent from "../agent.js";
import type * as agentData from "../agentData.js";
import type * as agentKeys from "../agentKeys.js";
import type * as aliasActions from "../aliasActions.js";
import type * as aliases from "../aliases.js";
import type * as benchSeed from "../benchSeed.js";
import type * as blobs from "../blobs.js";
import type * as broadcastActions from "../broadcastActions.js";
import type * as broadcasts from "../broadcasts.js";
import type * as cleanup from "../cleanup.js";
import type * as crons from "../crons.js";
import type * as delivery from "../delivery.js";
import type * as domainActions from "../domainActions.js";
import type * as domains from "../domains.js";
import type * as drafts from "../drafts.js";
import type * as exportActions from "../exportActions.js";
import type * as exportData from "../exportData.js";
import type * as fileData from "../fileData.js";
import type * as files from "../files.js";
import type * as functions from "../functions.js";
import type * as history from "../history.js";
import type * as historyActions from "../historyActions.js";
import type * as housekeeping from "../housekeeping.js";
import type * as http from "../http.js";
import type * as imports from "../imports.js";
import type * as inbound from "../inbound.js";
import type * as ingest from "../ingest.js";
import type * as lib_actionUser from "../lib/actionUser.js";
import type * as lib_agentText from "../lib/agentText.js";
import type * as lib_aliases from "../lib/aliases.js";
import type * as lib_auth from "../lib/auth.js";
import type * as lib_contactName from "../lib/contactName.js";
import type * as lib_crypto from "../lib/crypto.js";
import type * as lib_delivery from "../lib/delivery.js";
import type * as lib_domainState from "../lib/domainState.js";
import type * as lib_edgeBlob from "../lib/edgeBlob.js";
import type * as lib_fileLibrary from "../lib/fileLibrary.js";
import type * as lib_highlights from "../lib/highlights.js";
import type * as lib_history from "../lib/history.js";
import type * as lib_ics from "../lib/ics.js";
import type * as lib_inboundSignals from "../lib/inboundSignals.js";
import type * as lib_lists from "../lib/lists.js";
import type * as lib_mail from "../lib/mail.js";
import type * as lib_messages from "../lib/messages.js";
import type * as lib_mime from "../lib/mime.js";
import type * as lib_netGuard from "../lib/netGuard.js";
import type * as lib_password from "../lib/password.js";
import type * as lib_reactions from "../lib/reactions.js";
import type * as lib_resend from "../lib/resend.js";
import type * as lib_resendAuth from "../lib/resendAuth.js";
import type * as lib_rules from "../lib/rules.js";
import type * as lib_safeFetch from "../lib/safeFetch.js";
import type * as lib_searchQuery from "../lib/searchQuery.js";
import type * as lib_storage from "../lib/storage.js";
import type * as lib_team from "../lib/team.js";
import type * as lib_templates from "../lib/templates.js";
import type * as lib_threadRow from "../lib/threadRow.js";
import type * as lib_totp from "../lib/totp.js";
import type * as lib_usage from "../lib/usage.js";
import type * as lib_when from "../lib/when.js";
import type * as library from "../library.js";
import type * as lists from "../lists.js";
import type * as mail from "../mail.js";
import type * as mailActions from "../mailActions.js";
import type * as maintenance from "../maintenance.js";
import type * as migrationActions from "../migrationActions.js";
import type * as migrations from "../migrations.js";
import type * as people from "../people.js";
import type * as purge from "../purge.js";
import type * as rules from "../rules.js";
import type * as sendActions from "../sendActions.js";
import type * as senderInboxes from "../senderInboxes.js";
import type * as sessions from "../sessions.js";
import type * as settings from "../settings.js";
import type * as shared from "../shared.js";
import type * as splits from "../splits.js";
import type * as sync from "../sync.js";
import type * as templates from "../templates.js";
import type * as threads from "../threads.js";
import type * as usage from "../usage.js";
import type * as usageActions from "../usageActions.js";
import type * as users from "../users.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  account: typeof account;
  agent: typeof agent;
  agentData: typeof agentData;
  agentKeys: typeof agentKeys;
  aliasActions: typeof aliasActions;
  aliases: typeof aliases;
  benchSeed: typeof benchSeed;
  blobs: typeof blobs;
  broadcastActions: typeof broadcastActions;
  broadcasts: typeof broadcasts;
  cleanup: typeof cleanup;
  crons: typeof crons;
  delivery: typeof delivery;
  domainActions: typeof domainActions;
  domains: typeof domains;
  drafts: typeof drafts;
  exportActions: typeof exportActions;
  exportData: typeof exportData;
  fileData: typeof fileData;
  files: typeof files;
  functions: typeof functions;
  history: typeof history;
  historyActions: typeof historyActions;
  housekeeping: typeof housekeeping;
  http: typeof http;
  imports: typeof imports;
  inbound: typeof inbound;
  ingest: typeof ingest;
  "lib/actionUser": typeof lib_actionUser;
  "lib/agentText": typeof lib_agentText;
  "lib/aliases": typeof lib_aliases;
  "lib/auth": typeof lib_auth;
  "lib/contactName": typeof lib_contactName;
  "lib/crypto": typeof lib_crypto;
  "lib/delivery": typeof lib_delivery;
  "lib/domainState": typeof lib_domainState;
  "lib/edgeBlob": typeof lib_edgeBlob;
  "lib/fileLibrary": typeof lib_fileLibrary;
  "lib/highlights": typeof lib_highlights;
  "lib/history": typeof lib_history;
  "lib/ics": typeof lib_ics;
  "lib/inboundSignals": typeof lib_inboundSignals;
  "lib/lists": typeof lib_lists;
  "lib/mail": typeof lib_mail;
  "lib/messages": typeof lib_messages;
  "lib/mime": typeof lib_mime;
  "lib/netGuard": typeof lib_netGuard;
  "lib/password": typeof lib_password;
  "lib/reactions": typeof lib_reactions;
  "lib/resend": typeof lib_resend;
  "lib/resendAuth": typeof lib_resendAuth;
  "lib/rules": typeof lib_rules;
  "lib/safeFetch": typeof lib_safeFetch;
  "lib/searchQuery": typeof lib_searchQuery;
  "lib/storage": typeof lib_storage;
  "lib/team": typeof lib_team;
  "lib/templates": typeof lib_templates;
  "lib/threadRow": typeof lib_threadRow;
  "lib/totp": typeof lib_totp;
  "lib/usage": typeof lib_usage;
  "lib/when": typeof lib_when;
  library: typeof library;
  lists: typeof lists;
  mail: typeof mail;
  mailActions: typeof mailActions;
  maintenance: typeof maintenance;
  migrationActions: typeof migrationActions;
  migrations: typeof migrations;
  people: typeof people;
  purge: typeof purge;
  rules: typeof rules;
  sendActions: typeof sendActions;
  senderInboxes: typeof senderInboxes;
  sessions: typeof sessions;
  settings: typeof settings;
  shared: typeof shared;
  splits: typeof splits;
  sync: typeof sync;
  templates: typeof templates;
  threads: typeof threads;
  usage: typeof usage;
  usageActions: typeof usageActions;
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
