package mcpserver

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"regexp"
	"strings"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// Tool arguments. Fields are pointers / omitzero so only what the agent gave reaches Convex (zod strips the rest).

type selector struct {
	ThreadIDs []string `json:"threadIds,omitzero"`
	Query     *string  `json:"query,omitzero"`
	Box       *string  `json:"box,omitzero"`
	Limit     *float64 `json:"limit,omitzero"`
}

func (t timeArg) MarshalJSON() ([]byte, error) {
	if t.isNum {
		return json.Marshal(t.num)
	}
	return json.Marshal(t.str)
}

func numArg(f float64) *timeArg { return &timeArg{isNum: true, num: f} }

type triageAction struct {
	Type      string   `json:"type"`
	Until     *timeArg `json:"until,omitzero"`
	Add       []string `json:"add,omitzero"`
	Remove    []string `json:"remove,omitzero"`
	Kind      *string  `json:"kind,omitzero"`
	ForSender *bool    `json:"forSender,omitzero"`
	Days      *float64 `json:"days,omitzero"`
}

type ruleWhen struct {
	From          *string `json:"from,omitzero"`
	To            *string `json:"to,omitzero"`
	Subject       *string `json:"subject,omitzero"`
	HasAttachment *bool   `json:"hasAttachment,omitzero"`
	List          *string `json:"list,omitzero"`
}

type empty struct{}

type person struct {
	Name    string `json:"name"`
	Address string `json:"address"`
}

func who(x person) string {
	if x.Name != "" {
		return x.Name + " <" + x.Address + ">"
	}
	return x.Address
}

func (s *server) callText(ctx context.Context, op string, args any) (*mcp.CallToolResult, error) {
	raw, err := s.gw.call(ctx, op, args)
	if err != nil {
		return nil, err
	}
	return text(jsonOf(raw)), nil
}

// passThrough registers a tool that sends its arguments as they are and answers with the JSON result.
func passThrough[In any](s *server, name, title, description string, schema S, ann S) {
	addTool(s, name, title, description, schema, ann, func(ctx context.Context, a In) (*mcp.CallToolResult, error) {
		return s.callText(ctx, name, a)
	})
}

// dryRunText renders a gated change: the preview JSON (without its sample) plus the sample rows.
func dryRunText(raw json.RawMessage) string {
	v, err := parseOrdered(raw)
	if err != nil || !v.get("dryRun").truthy() {
		return jsonOf(raw)
	}
	var rows []row
	if smp := v.get("sample"); smp != nil && smp.kind == jArr {
		var r struct {
			Sample []row `json:"sample"`
		}
		_ = json.Unmarshal(raw, &r)
		rows = r.Sample
	}
	return jsonText(v.without("sample")) + "\n" + rowsBlock(rows, "sample:")
}

var relSince = regexp.MustCompile(`(?i)^\d+(\.\d+)?\s*(m|min|h|d|w)$`)

func (s *server) register() {
	// ---------- look ----------

	addTool(s, "whoami", "Who am I", "This key's name, permissions (scopes), how sending works for it, the addresses and aliases it can send from, and the person's time zone and current local time. Call this first.", input(), annRead,
		func(ctx context.Context, _ empty) (*mcp.CallToolResult, error) {
			raw, err := s.gw.call(ctx, "whoami", nil)
			if err != nil {
				return nil, err
			}
			v, err := parseOrdered(raw)
			if err != nil || v.kind != jObj {
				v = &jvalue{kind: jObj}
			}
			v.set("timeZone", &jvalue{kind: jStr, str: s.zone})
			v.set("localTime", &jvalue{kind: jStr, str: s.now().Format("Monday, 2 January 2006 at 15:04")})
			return text(jsonText(v)), nil
		})

	passThrough[empty](s, "overview", "Mailbox overview", "Unread and per-box counts, every label in use (with thread counts), scheduled sends, snoozes returning within a day, and any Resend quota warning.", input(), annRead)

	type listIn struct {
		Box    *string  `json:"box,omitzero"`
		Kinds  []string `json:"kinds,omitzero"`
		Label  *string  `json:"label,omitzero"`
		Limit  *float64 `json:"limit,omitzero"`
		Cursor *string  `json:"cursor,omitzero"`
	}
	type page struct {
		Threads []row  `json:"threads"`
		Cursor  string `json:"cursor"`
		More    bool   `json:"more"`
	}
	more := func(p page) string {
		if p.More && p.Cursor != "" {
			return "\nmore: cursor=" + p.Cursor
		}
		return ""
	}
	addTool(s, "list_threads", "List threads", "Newest threads in a box, one line each. Page with the returned cursor.",
		input(
			opt("box", desc(str(), "inbox (default), later, aside, snoozed, screener, spam, archive, trash, starred, sent.")),
			opt("kinds", arr(enum(kinds...))),
			opt("label", str()),
			opt("limit", desc(integer(1, 100), "Default 30.")),
			opt("cursor", str()),
		), annRead,
		func(ctx context.Context, a listIn) (*mcp.CallToolResult, error) {
			var r page
			if err := s.gw.callInto(ctx, "list_threads", a, &r); err != nil {
				return nil, err
			}
			box := "inbox"
			if a.Box != nil {
				box = *a.Box
			}
			return text(rowsBlock(r.Threads, fmt.Sprintf("%d thread(s) in %s", len(r.Threads), box)) + more(r)), nil
		})

	type searchIn struct {
		Query  string   `json:"query"`
		Box    *string  `json:"box,omitzero"`
		Limit  *float64 `json:"limit,omitzero"`
		Cursor *string  `json:"cursor,omitzero"`
	}
	addTool(s, "search", "Search mail", "Search in EchoMail's syntax across all mail (trash and spam only with in:trash / in:spam). Returns threads, one line each.",
		input(
			req("query", strMax(1000)),
			opt("box", str()),
			opt("limit", desc(integer(1, 200), "Default 30.")),
			opt("cursor", str()),
		), annRead,
		func(ctx context.Context, a searchIn) (*mcp.CallToolResult, error) {
			var r page
			if err := s.gw.callInto(ctx, "search", a, &r); err != nil {
				return nil, err
			}
			return text(rowsBlock(r.Threads, fmt.Sprintf("%d thread(s) for “%s”", len(r.Threads), a.Query)) + more(r)), nil
		})

	type readIn struct {
		ThreadIDs    []string `json:"threadIds"`
		MaxChars     *float64 `json:"maxChars,omitzero"`
		StripQuotes  *bool    `json:"stripQuotes,omitzero"`
		LastMessages *float64 `json:"lastMessages,omitzero"`
		MarkRead     *bool    `json:"markRead,omitzero"`
	}
	addTool(s, "read_threads", "Read threads", "Full messages for up to 25 threads at once, as plain text with quoted history removed. Reading doesn't mark them read unless markRead is true.",
		input(
			req("threadIds", arrN(str(), 1, 25)),
			opt("maxChars", desc(integer(200, 100_000), "Per message. Default 6000.")),
			opt("stripQuotes", desc(boolean(), "Default true.")),
			opt("lastMessages", desc(integer(1, 100), "Only the last N messages of each thread.")),
			opt("markRead", boolean()),
		), S{"readOnlyHint": false, "destructiveHint": false, "idempotentHint": true, "openWorldHint": false},
		func(ctx context.Context, a readIn) (*mcp.CallToolResult, error) {
			raw, err := s.gw.call(ctx, "read_threads", a)
			if err != nil {
				return nil, err
			}
			return text(formatThreads(raw)), nil
		})

	type attIn struct {
		AttachmentIDs []string `json:"attachmentIds"`
		SaveTo        *string  `json:"saveTo,omitzero"`
		AsText        *bool    `json:"asText,omitzero"`
		MaxChars      *float64 `json:"maxChars,omitzero"`
	}
	addTool(s, "get_attachments", "Get attachments", "Fetches attachments by id (ids come from read_threads). With saveTo, saves them into that folder (never overwrites). With asText, returns the content of text files (txt, csv, json, html, ics…). Otherwise returns short-lived download links.",
		input(
			req("attachmentIds", arrN(str(), 1, 50)),
			opt("saveTo", desc(str(), "A folder, e.g. ~/Downloads/EchoMail.")),
			opt("asText", boolean()),
			opt("maxChars", desc(integer(100, 200_000), "For asText. Default 20000.")),
		), annWrite,
		func(ctx context.Context, a attIn) (*mcp.CallToolResult, error) {
			return s.getAttachments(ctx, a.AttachmentIDs, a.SaveTo, a.AsText != nil && *a.AsText, a.MaxChars)
		})

	type aggIn struct {
		Selector selector `json:"selector"`
		By       *string  `json:"by,omitzero"`
		Top      *float64 `json:"top,omitzero"`
	}
	passThrough[aggIn](s, "aggregate", "Group and count", "Groups up to 5000 threads by sender, domain, kind, folder, label or month, with thread and unread counts. Use it to find who floods the inbox before bulk actions.",
		input(req("selector", selectorSchema), opt("by", enum("sender", "domain", "kind", "folder", "label", "month")), opt("top", integer(1, 200))), annRead)

	type contactsIn struct {
		Address *string  `json:"address,omitzero"`
		Q       *string  `json:"q,omitzero"`
		Sort    *string  `json:"sort,omitzero"`
		Limit   *float64 `json:"limit,omitzero"`
	}
	passThrough[contactsIn](s, "contacts", "Contacts", "People from your correspondence. With address: that person's name, history and whether they're allowed or blocked. Otherwise a list filtered by q.",
		input(opt("address", str()), opt("q", str()), opt("sort", enum("recent", "most", "name")), opt("limit", integer(1, 500))), annRead)

	type draftIDOpt struct {
		DraftID *string `json:"draftId,omitzero"`
	}
	passThrough[draftIDOpt](s, "drafts", "Drafts", "Lists drafts and scheduled sends, or one draft in full with draftId.", input(opt("draftId", str())), annRead)

	type configIn struct {
		What string `json:"what"`
	}
	passThrough[configIn](s, "config", "Read settings", "Reads one part of the setup: rules, aliases, outside_mailboxes, sender_inboxes, templates, splits, settings, sender_lists (allowed/blocked), labels, addresses.",
		input(req("what", enum("rules", "aliases", "outside_mailboxes", "sender_inboxes", "templates", "splits", "settings", "sender_lists", "labels", "addresses"))), annRead)

	type activityIn struct {
		Limit *float64 `json:"limit,omitzero"`
	}
	addTool(s, "activity", "My activity", "What this key changed recently, with action ids you can undo.", input(opt("limit", integer(1, 200))), annRead,
		func(ctx context.Context, a activityIn) (*mcp.CallToolResult, error) {
			var r struct {
				Actions []struct {
					ID       string  `json:"id"`
					Tool     string  `json:"tool"`
					Summary  string  `json:"summary"`
					Undoable bool    `json:"undoable"`
					UndoneAt float64 `json:"undoneAt"`
					At       float64 `json:"at"`
					RunID    *string `json:"runId"`
				} `json:"actions"`
			}
			if err := s.gw.callInto(ctx, "activity", a, &r); err != nil {
				return nil, err
			}
			lines := make([]string, 0, len(r.Actions))
			for _, x := range r.Actions {
				l := x.ID + " | " + when(x.At) + " | " + x.Tool + " | " + x.Summary
				if x.UndoneAt != 0 {
					l += " | undone"
				} else if x.Undoable {
					l += " | undoable"
				}
				if x.RunID != nil && *x.RunID == s.gw.runID {
					l += " | this session"
				}
				lines = append(lines, l)
			}
			if len(lines) == 0 {
				return text("(nothing yet)"), nil
			}
			return text(strings.Join(lines, "\n")), nil
		})

	type waitIn struct {
		Query          *string  `json:"query,omitzero"`
		TimeoutSeconds *float64 `json:"timeoutSeconds,omitzero"`
		Since          *timeArg `json:"since,omitzero"`
	}
	addTool(s, "wait_for_mail", "Wait for mail", "Waits until a new message matching the query arrives (e.g. a sign-up code or a reply), then returns it. Checks every few seconds.",
		input(
			opt("query", desc(str(), "e.g. `from:noreply@service.com subject:code`. Empty = any new message.")),
			opt("timeoutSeconds", desc(integer(5, 600), "Default 120.")),
			opt("since", desc(strOrNum(), "Only mail after this time: ISO, epoch milliseconds, or 5m (that long ago). Default: 5 seconds ago. When waiting for an answer to something you just sent, pass the time from just before you sent it so a fast reply isn't missed.")),
		), annRead,
		func(ctx context.Context, a waitIn) (*mcp.CallToolResult, error) {
			return s.waitForMail(ctx, a.Query, a.TimeoutSeconds, a.Since)
		})

	// ---------- triage ----------

	type updateIn struct {
		Selector     selector       `json:"selector"`
		Action       *triageAction  `json:"action,omitzero"`
		Actions      []triageAction `json:"actions,omitzero"`
		ConfirmToken *string        `json:"confirmToken,omitzero"`
	}
	addTool(s, "update_threads", "Triage threads", "Applies actions to many threads: done (archive), inbox, later (reply later), aside (set aside), snooze (until), trash, spam, not_spam, read, unread, star, unstar, labels (add/remove; a new label name creates it), category (kind, forSender), follow_up (days; 0 clears). Give one `action`, or `actions` to do several in order (e.g. label, then read, then done) as one undoable change. Over 50 threads returns a dry run with confirmToken first. Undo with the returned actionIds. spam and not_spam also block or allow the sender for future mail, and category with forSender files their future mail; undo doesn't reverse those (set_sender does).",
		input(
			req("selector", selectorSchema),
			opt("action", triageActionSchema),
			opt("actions", desc(arrN(triageActionSchema, 1, 6), "Several actions applied in order, instead of action.")),
			opt("confirmToken", str()),
		), annWrite,
		func(ctx context.Context, a updateIn) (*mcp.CallToolResult, error) {
			if a.Action == nil && a.Actions == nil {
				return fail("Give `action` (one) or `actions` (several, in order)."), nil
			}
			fix := func(x triageAction) (triageAction, error) {
				if x.Until != nil {
					t, err := parseWhen(*x.Until, s.now())
					if err != nil {
						return x, err
					}
					x.Until = numArg(t)
				}
				return x, nil
			}
			out := updateIn{Selector: a.Selector, ConfirmToken: a.ConfirmToken}
			if a.Actions != nil {
				out.Actions = make([]triageAction, len(a.Actions))
				for i, x := range a.Actions {
					f, err := fix(x)
					if err != nil {
						return nil, err
					}
					out.Actions[i] = f
				}
			} else {
				f, err := fix(*a.Action)
				if err != nil {
					return nil, err
				}
				out.Action = &f
			}
			raw, err := s.gw.call(ctx, "update_threads", out)
			if err != nil {
				return nil, err
			}
			return text(dryRunText(raw)), nil
		})

	type screenIn struct {
		ThreadIDs []string `json:"threadIds"`
		Approve   bool     `json:"approve"`
		Kind      *string  `json:"kind,omitzero"`
	}
	passThrough[screenIn](s, "screen", "Screener", "Approves (optionally into a category) or blocks first-time senders waiting in the Screener. Applies to everything waiting from each sender.",
		input(req("threadIds", arrN(str(), 1, 200)), req("approve", boolean()), opt("kind", enum(kinds...))), annWrite)

	type senderIn struct {
		Address string `json:"address"`
		List    string `json:"list"`
	}
	passThrough[senderIn](s, "set_sender", "Allow or block a sender", "Puts an address (or @domain) on the allow list, the block list, or neither.",
		input(req("address", str()), req("list", enum("allow", "block", "none"))), annWrite)

	type imagesIn struct {
		Sender string `json:"sender"`
	}
	passThrough[imagesIn](s, "allow_images", "Always load images", "Always load remote images from this sender (address or @domain).", input(req("sender", str())), annWrite)

	type undoIn struct {
		ActionIDs []string `json:"actionIds,omitzero"`
		WholeRun  *bool    `json:"wholeRun,omitzero"`
	}
	passThrough[undoIn](s, "undo", "Undo", "Puts threads back as they were before given actions (actionIds from update_threads/activity), or before everything this session did (wholeRun). Restores box, read, star, labels, category, snooze and follow-up.",
		input(opt("actionIds", arrN(str(), -1, 100)), opt("wholeRun", boolean())), annWrite)

	// ---------- write ----------

	type draftIn struct {
		DraftID      *string           `json:"draftId,omitzero"`
		Mode         *string           `json:"mode,omitzero"`
		ThreadID     *string           `json:"threadId,omitzero"`
		MessageID    *string           `json:"messageId,omitzero"`
		From         *string           `json:"from,omitzero"`
		To           *string           `json:"to,omitzero"`
		Cc           *string           `json:"cc,omitzero"`
		Bcc          *string           `json:"bcc,omitzero"`
		Subject      *string           `json:"subject,omitzero"`
		Body         *string           `json:"body,omitzero"`
		Template     *string           `json:"template,omitzero"`
		Variables    map[string]string `json:"variables,omitzero"`
		FollowUpDays *float64          `json:"followUpDays,omitzero"`
		KeepQuote    *bool             `json:"keepQuote,omitzero"`
	}
	passThrough[draftIn](s, "draft", "Write a draft", "Creates or edits a draft. New: give to, subject, body. Reply / replyAll / forward: give threadId (latest message) or messageId; your body goes above the quoted original. Edit: give draftId and the fields to change. Optional template (by name) with variables, from (one of your addresses/aliases), followUpDays. Body is plain text.",
		input(
			opt("draftId", str()),
			opt("mode", enum("new", "reply", "replyAll", "forward")),
			opt("threadId", str()),
			opt("messageId", str()),
			opt("from", str()),
			opt("to", desc(str(), "Comma-separated, e.g. `Ann <ann@x.com>, bob@y.com`.")),
			opt("cc", str()),
			opt("bcc", str()),
			opt("subject", str()),
			opt("body", str()),
			opt("template", str()),
			opt("variables", desc(record(), "Template variables, e.g. { firstName: 'Ann' }.")),
			opt("followUpDays", desc(integer(0, 60), "Bring the thread back if nobody replies in N days.")),
			opt("keepQuote", desc(boolean(), "Replies: keep the quoted original (default true).")),
		), annWrite)

	type attachIn struct {
		DraftID string   `json:"draftId"`
		Paths   []string `json:"paths"`
	}
	addTool(s, "attach_files", "Attach local files", "Attaches files from this computer to a draft (absolute paths or ~/…). Hidden files and folders are refused; 30 MB per email.",
		input(req("draftId", str()), req("paths", arrN(str(), 1, 20))), annWrite,
		func(ctx context.Context, a attachIn) (*mcp.CallToolResult, error) {
			return s.attachFiles(ctx, a.DraftID, a.Paths), nil
		})

	type draftIDReq struct {
		DraftID string `json:"draftId"`
	}
	passThrough[draftIDReq](s, "discard_draft", "Discard draft", "Deletes a draft and its attachments.", input(req("draftId", str())), S{"readOnlyHint": false, "destructiveHint": true, "openWorldHint": false})

	type sendIn struct {
		DraftID string   `json:"draftId"`
		At      *timeArg `json:"at,omitzero"`
	}
	addTool(s, "send", "Send a draft", "Sends a draft. Needs the send permission. The sent copy appears under sent; a reply stays in its thread's box. Follows this key's send hold: the mail waits under Scheduled in EchoMail for the hold minutes (cancel_send stops it) unless the hold is 0. `at` schedules for later. Counts toward the key's sends-per-hour limit (one per recipient).",
		input(req("draftId", str()), opt("at", strOrNum())), S{"readOnlyHint": false, "destructiveHint": true, "openWorldHint": true},
		func(ctx context.Context, a sendIn) (*mcp.CallToolResult, error) {
			if a.At != nil {
				t, err := parseWhen(*a.At, s.now())
				if err != nil {
					return nil, err
				}
				a.At = numArg(t)
			}
			return s.callText(ctx, "send", a)
		})

	passThrough[draftIDReq](s, "cancel_send", "Cancel a send", "Stops a scheduled or held send and turns it back into a draft.", input(req("draftId", str())), annWrite)

	type recipient struct {
		To        string            `json:"to"`
		Variables map[string]string `json:"variables,omitzero"`
	}
	type mergeIn struct {
		Recipients   []recipient `json:"recipients"`
		Subject      *string     `json:"subject,omitzero"`
		Body         *string     `json:"body,omitzero"`
		Template     *string     `json:"template,omitzero"`
		From         *string     `json:"from,omitzero"`
		At           *timeArg    `json:"at,omitzero"`
		ConfirmToken *string     `json:"confirmToken,omitzero"`
	}
	addTool(s, "mail_merge", "Mail merge", "Sends one personal email per recipient from a subject and body (or a template) with {{variables}} ({{firstName}}, {{name}}, {{email}}, {{date}} and your own). First call returns a preview and confirmToken; call again with it to send. Up to 200 recipients; counts toward the sends-per-hour limit.",
		input(
			req("recipients", arrN(obj(req("to", str()), opt("variables", record())), 1, 200)),
			opt("subject", str()),
			opt("body", str()),
			opt("template", str()),
			opt("from", str()),
			opt("at", strOrNum()),
			opt("confirmToken", str()),
		), S{"readOnlyHint": false, "destructiveHint": true, "openWorldHint": true},
		func(ctx context.Context, a mergeIn) (*mcp.CallToolResult, error) {
			if a.At != nil {
				t, err := parseWhen(*a.At, s.now())
				if err != nil {
					return nil, err
				}
				a.At = numArg(t)
			}
			return s.callText(ctx, "mail_merge", a)
		})

	type unsubIn struct {
		MessageIDs []string `json:"messageIds"`
		Confirmed  *bool    `json:"confirmed,omitzero"`
	}
	passThrough[unsubIn](s, "unsubscribe", "Unsubscribe", "Unsubscribes from mailing lists using the messages' unsubscribe headers (one-click or a short email). One message per list is enough. messageIds come from read_threads (it says when unsubscribe is available). Some lists only offer a web page; those come back as links.",
		input(
			req("messageIds", arrN(str(), 1, 100)),
			opt("confirmed", desc(boolean(), "Only needed when a result says needs_confirm: the unsubscribe email would go to a different domain than the sender's. Pass true once the person agrees.")),
		), S{"readOnlyHint": false, "destructiveHint": false, "openWorldHint": true})

	type inviteIn struct {
		MessageID string `json:"messageId"`
		Answer    string `json:"answer"`
		Confirmed *bool  `json:"confirmed,omitzero"`
	}
	passThrough[inviteIn](s, "respond_invite", "Answer an invitation", "Accepts, tentatively accepts or declines a calendar invitation (messageId from read_threads). Emails the answer to the organizer with a calendar reply.",
		input(
			req("messageId", str()),
			req("answer", enum("accepted", "tentative", "declined")),
			opt("confirmed", desc(boolean(), "Only needed when a result says needsConfirm: the organizer is on a different domain than the sender. Pass true once the person agrees.")),
		), S{"readOnlyHint": false, "destructiveHint": false, "openWorldHint": true})

	// ---------- configure ----------

	type ruleThen struct {
		Label     *string `json:"label,omitzero"`
		MoveTo    *string `json:"moveTo,omitzero"`
		MarkRead  *bool   `json:"markRead,omitzero"`
		Star      *bool   `json:"star,omitzero"`
		Kind      *string `json:"kind,omitzero"`
		ForwardTo *string `json:"forwardTo,omitzero"`
	}
	type rulesIn struct {
		Op      string    `json:"op"`
		ID      *string   `json:"id,omitzero"`
		Name    *string   `json:"name,omitzero"`
		Enabled *bool     `json:"enabled,omitzero"`
		When    *ruleWhen `json:"when,omitzero"`
		Then    *ruleThen `json:"then,omitzero"`
	}
	passThrough[rulesIn](s, "rules", "Save or remove a rule", "Rules run on new mail only; apply the same change to existing mail with update_threads. Conditions are case-insensitive \"contains\" matches, all must hold: from (name or address, e.g. 'shopmart.com'), to, subject, hasAttachment, list ('any' or part of the List-Id). save: name, when { from, to, subject, hasAttachment, list }, then { label, moveTo (archive|aside|later|trash|spam), markRead, star, kind, forwardTo }. forwardTo needs the send permission. remove: id. Try a rule first with test_rule.",
		input(
			req("op", enum("save", "remove")),
			opt("id", str()),
			opt("name", str()),
			opt("enabled", boolean()),
			opt("when", ruleWhenSchema),
			opt("then", obj(
				opt("label", str()),
				opt("moveTo", enum("archive", "aside", "later", "trash", "spam")),
				opt("markRead", boolean()),
				opt("star", boolean()),
				opt("kind", enum(kinds...)),
				opt("forwardTo", str()),
			)),
		), annWrite)

	type testRuleIn struct {
		When ruleWhen `json:"when"`
		Scan *float64 `json:"scan,omitzero"`
	}
	addTool(s, "test_rule", "Test a rule", "Shows which recent received mail a rule's conditions would catch, without saving anything. Pair with update_threads to apply it to existing mail.",
		input(req("when", ruleWhenSchema), opt("scan", desc(integer(50, 3000), "How many recent messages to check. Default 1000."))), annRead,
		func(ctx context.Context, a testRuleIn) (*mcp.CallToolResult, error) {
			var r struct {
				Scanned float64 `json:"scanned"`
				Threads float64 `json:"threads"`
				Sample  []row   `json:"sample"`
			}
			if err := s.gw.callInto(ctx, "test_rule", a, &r); err != nil {
				return nil, err
			}
			return text(rowsBlock(r.Sample, fmt.Sprintf("%s thread(s) match among the last %s messages", jsNumber(r.Threads), jsNumber(r.Scanned)))), nil
		})

	type aliasesIn struct {
		Op        string   `json:"op"`
		ID        *string  `json:"id,omitzero"`
		Label     *string  `json:"label,omitzero"`
		Local     *string  `json:"local,omitzero"`
		DomainID  *string  `json:"domainId,omitzero"`
		Note      *string  `json:"note,omitzero"`
		On        *bool    `json:"on,omitzero"`
		ToKind    *string  `json:"toKind,omitzero"`
		ForwardTo []string `json:"forwardTo,omitzero"`
	}
	passThrough[aliasesIn](s, "aliases", "Manage aliases", "create: label (what it's for), optional local name (random if omitted), domainId, note, toKind (category for its mail), forwardTo (outside mailbox ids; needs send). update: id with label, note, on (false turns it off), toKind, forwardTo. remove: id.",
		input(
			req("op", enum("create", "update", "remove")),
			opt("id", str()),
			opt("label", str()),
			opt("local", str()),
			opt("domainId", str()),
			opt("note", str()),
			opt("on", boolean()),
			opt("toKind", enum(kinds...)),
			opt("forwardTo", arr(str())),
		), annWrite)

	type matchValue struct {
		Value string `json:"value"`
	}
	type senderInboxesIn struct {
		Op             string       `json:"op"`
		ID             *string      `json:"id,omitzero"`
		Name           *string      `json:"name,omitzero"`
		Match          []matchValue `json:"match,omitzero"`
		KeepInInbox    *bool        `json:"keepInInbox,omitzero"`
		IncludeReplies *bool        `json:"includeReplies,omitzero"`
	}
	passThrough[senderInboxesIn](s, "sender_inboxes", "Manage sender inboxes", "A sender inbox collects mail from exact addresses or whole domains. create: name, match [{ value: 'ann@x.com' | 'x.com' }], keepInInbox, includeReplies. update: id + fields. remove: id.",
		input(
			req("op", enum("create", "update", "remove")),
			opt("id", str()),
			opt("name", str()),
			opt("match", arr(obj(req("value", str())))),
			opt("keepInInbox", boolean()),
			opt("includeReplies", boolean()),
		), annWrite)

	type templatesIn struct {
		Op      string  `json:"op"`
		ID      *string `json:"id,omitzero"`
		Kind    *string `json:"kind,omitzero"`
		Name    *string `json:"name,omitzero"`
		Subject *string `json:"subject,omitzero"`
		Body    *string `json:"body,omitzero"`
	}
	passThrough[templatesIn](s, "templates", "Manage templates", "save: name, body, optional subject, kind (template|snippet), id to update. remove: id. Bodies can use {{firstName}}, {{name}}, {{email}}, {{date}}.",
		input(req("op", enum("save", "remove")), opt("id", str()), opt("kind", enum("template", "snippet")), opt("name", str()), opt("subject", str()), opt("body", str())), annWrite)

	type splitsIn struct {
		Op    string  `json:"op"`
		ID    *string `json:"id,omitzero"`
		Name  *string `json:"name,omitzero"`
		Query *string `json:"query,omitzero"`
	}
	passThrough[splitsIn](s, "splits", "Manage splits", "Splits are saved searches shown as tabs in Split view. create: name, query. remove: id.",
		input(req("op", enum("create", "remove")), opt("id", str()), opt("name", str()), opt("query", str())), annWrite)

	// ---------- destroy ----------

	type deleteIn struct {
		Selector     selector `json:"selector"`
		ConfirmToken *string  `json:"confirmToken,omitzero"`
	}
	addTool(s, "delete_forever", "Delete forever", "Permanently deletes threads that are already in the trash. Always returns a dry run with confirmToken first. Can't be undone. Needs the destroy permission.",
		input(req("selector", selectorSchema), opt("confirmToken", str())), S{"readOnlyHint": false, "destructiveHint": true, "idempotentHint": true, "openWorldHint": false},
		func(ctx context.Context, a deleteIn) (*mcp.CallToolResult, error) {
			raw, err := s.gw.call(ctx, "delete_forever", a)
			if err != nil {
				return nil, err
			}
			return text(dryRunText(raw)), nil
		})
}

// ---------- read_threads ----------

type message struct {
	ID        string   `json:"id"`
	Direction string   `json:"direction"`
	From      person   `json:"from"`
	To        []person `json:"to"`
	Cc        []person `json:"cc"`
	Date      float64  `json:"date"`
	Subject   string   `json:"subject"`
	Body      string   `json:"body"`
	Truncated bool     `json:"truncated"`
	Auth      *struct {
		SPF   *string `json:"spf"`
		DKIM  *string `json:"dkim"`
		DMARC *string `json:"dmarc"`
	} `json:"auth"`
	Spam *struct {
		Score   float64  `json:"score"`
		Reasons []string `json:"reasons"`
	} `json:"spam"`
	Attachments []struct {
		ID          string  `json:"id"`
		Filename    string  `json:"filename"`
		ContentType string  `json:"contentType"`
		Size        float64 `json:"size"`
	} `json:"attachments"`
	Unsubscribe *struct {
		Done bool `json:"done"`
	} `json:"unsubscribe"`
	Invite *struct {
		Summary  string  `json:"summary"`
		Start    float64 `json:"start"`
		End      float64 `json:"end"`
		Location string  `json:"location"`
		Response string  `json:"response"`
	} `json:"invite"`
	SentBy string `json:"sentBy"`
}

type fullThread struct {
	ID      string   `json:"id"`
	Folder  string   `json:"folder"`
	Kind    string   `json:"kind"`
	Labels  []string `json:"labels"`
	Unread  bool     `json:"unread"`
	Starred bool     `json:"starred"`
	Alias   *struct {
		Address string `json:"address"`
	} `json:"alias"`
	OmittedMessages float64   `json:"omittedMessages"`
	Messages        []message `json:"messages"`
}

func orQ(p *string) string {
	if p == nil {
		return "?"
	}
	return *p
}

func joinWho(xs []person) string {
	out := make([]string, len(xs))
	for i, x := range xs {
		out[i] = who(x)
	}
	return strings.Join(out, ", ")
}

func sizeText(n float64) string {
	if n < 1024 {
		return jsNumber(n) + " B"
	}
	return jsNumber(math.Ceil(n/1024)) + " KB"
}

// formatMessage: trusted metadata (ids, direction, date, auth, spam signals, unsubscribe) stays outside; everything a
// sender controls (names, addresses, subject, attachment names, invitation text, body) goes in one untrusted block.
func formatMessage(m message) string {
	dir := "received"
	if m.Direction == "out" {
		dir = "sent"
	}
	head := "### message " + m.ID + " · " + dir + " " + when(m.Date)
	if m.SentBy != "" {
		head += " by " + m.SentBy
	}
	trusted := []string{head}
	if m.Auth != nil && m.Direction == "in" {
		trusted = append(trusted, "auth: spf="+orQ(m.Auth.SPF)+" dkim="+orQ(m.Auth.DKIM)+" dmarc="+orQ(m.Auth.DMARC))
	}
	if m.Spam != nil && m.Spam.Score > 0 {
		trusted = append(trusted, "spam signals ("+jsNumber(m.Spam.Score)+"): "+strings.Join(m.Spam.Reasons, "; "))
	}
	if len(m.Attachments) > 0 {
		ids := make([]string, len(m.Attachments))
		for i, x := range m.Attachments {
			ids[i] = x.ID
		}
		trusted = append(trusted, "attachment ids: "+strings.Join(ids, ", "))
	}
	if m.Unsubscribe != nil {
		if m.Unsubscribe.Done {
			trusted = append(trusted, "unsubscribe: already done")
		} else {
			trusted = append(trusted, "unsubscribe: available (unsubscribe tool with this message id)")
		}
	}
	mail := []string{"from: " + who(m.From), "to: " + joinWho(m.To)}
	if len(m.Cc) > 0 {
		mail = append(mail, "cc: "+joinWho(m.Cc))
	}
	mail = append(mail, "subject: "+m.Subject)
	if len(m.Attachments) > 0 {
		parts := make([]string, len(m.Attachments))
		for i, x := range m.Attachments {
			parts[i] = fmt.Sprintf("%s (%s, %s, id %s)", x.Filename, x.ContentType, sizeText(x.Size), x.ID)
		}
		mail = append(mail, "attachments: "+strings.Join(parts, "; "))
	}
	if iv := m.Invite; iv != nil {
		l := "invitation: " + iv.Summary + " " + when(iv.Start) + "–" + when(iv.End)
		if iv.Location != "" {
			l += " at " + iv.Location
		}
		if iv.Response != "" {
			l += " · answered " + iv.Response
		}
		mail = append(mail, l)
	}
	body := m.Body
	if m.Truncated {
		body += "\n[truncated: raise maxChars to see more]"
	}
	return strings.Join(trusted, "\n") + "\n" + untrusted(strings.Join(mail, "\n")+"\n\n"+body)
}

func formatThreads(raw json.RawMessage) string {
	var r struct {
		Threads []json.RawMessage `json:"threads"`
	}
	_ = json.Unmarshal(raw, &r)
	parts := make([]string, 0, len(r.Threads))
	for _, tr := range r.Threads {
		var keys map[string]json.RawMessage
		_ = json.Unmarshal(tr, &keys)
		if e, ok := keys["error"]; ok {
			var id, msg string
			_ = json.Unmarshal(keys["id"], &id)
			if json.Unmarshal(e, &msg) != nil {
				msg = jsonOf(e)
			}
			parts = append(parts, "## "+id+"\n("+msg+")")
			continue
		}
		var t fullThread
		_ = json.Unmarshal(tr, &t)
		head := "## thread " + t.ID + " · " + t.Folder + " · " + t.Kind
		if len(t.Labels) > 0 {
			ls := make([]string, len(t.Labels))
			for i, l := range t.Labels {
				ls[i] = "#" + l
			}
			head += " · " + strings.Join(ls, " ")
		}
		if t.Unread {
			head += " · unread"
		}
		if t.Starred {
			head += " · starred"
		}
		if t.Alias != nil {
			head += " · via alias " + t.Alias.Address
		}
		if t.OmittedMessages != 0 {
			head += " · " + jsNumber(t.OmittedMessages) + " earlier message(s) omitted"
		}
		blocks := []string{head}
		for _, m := range t.Messages {
			blocks = append(blocks, formatMessage(m))
		}
		parts = append(parts, strings.Join(blocks, "\n\n"))
	}
	return strings.Join(parts, "\n\n")
}

// ---------- wait_for_mail ----------

func (s *server) waitForMail(ctx context.Context, query *string, timeoutSeconds *float64, sinceArg *timeArg) (*mcp.CallToolResult, error) {
	start := float64(s.now().UnixMilli())
	var since float64
	switch {
	case sinceArg == nil:
		since = start - 5_000
	case !sinceArg.isNum && relSince.MatchString(strings.TrimFunc(sinceArg.str, isJSSpace)):
		t, err := parseWhen(*sinceArg, time.UnixMilli(int64(start)))
		if err != nil {
			return nil, err
		}
		since = 2*start - t // a relative since (5m) means that long ago
	default:
		t, err := parseWhen(*sinceArg, s.now())
		if err != nil {
			return nil, err
		}
		since = t
	}
	timeout := 120.0
	if timeoutSeconds != nil {
		timeout = *timeoutSeconds
	}
	deadline := start + timeout*1000
	type hit struct {
		MessageID string  `json:"messageId"`
		ThreadID  string  `json:"threadId"`
		From      person  `json:"from"`
		Subject   string  `json:"subject"`
		Date      float64 `json:"date"`
		Recipient *string `json:"recipient"`
	}
	type sinceArgs struct {
		Since float64 `json:"since"`
		Query *string `json:"query,omitzero"`
	}
	for {
		var r struct {
			Messages []hit `json:"messages"`
		}
		if err := s.gw.callInto(ctx, "messages_since", sinceArgs{since, query}, &r); err != nil {
			return nil, err
		}
		if len(r.Messages) > 0 {
			h := r.Messages[0]
			var read struct {
				Threads []struct {
					Messages []struct {
						ID   string `json:"id"`
						Body string `json:"body"`
					} `json:"messages"`
				} `json:"threads"`
			}
			if err := s.gw.callInto(ctx, "read_threads", map[string]any{"threadIds": []string{h.ThreadID}, "lastMessages": 3, "maxChars": 8000}, &read); err != nil {
				return nil, err
			}
			body := ""
			if len(read.Threads) > 0 {
				for _, m := range read.Threads[0].Messages {
					if m.ID == h.MessageID {
						body = m.Body
						break
					}
				}
			}
			to := ""
			if h.Recipient != nil {
				to = *h.Recipient
			}
			out := "Arrived " + when(h.Date) + " · thread " + h.ThreadID + " · message " + h.MessageID + "\n" +
				untrusted("from: "+who(h.From)+"\nto: "+to+"\nsubject: "+h.Subject+"\n\n"+body)
			if len(r.Messages) > 1 {
				out += fmt.Sprintf("\n(%d more matching message(s) also arrived)", len(r.Messages)-1)
			}
			return text(out), nil
		}
		if float64(s.now().UnixMilli()) > deadline {
			return text(fmt.Sprintf("Nothing matching arrived in %s s. Call again to keep waiting (pass since=%s).", jsNumber(timeout), jsNumber(since))), nil
		}
		if err := s.sleep(ctx, 4*time.Second); err != nil {
			return nil, err
		}
	}
}
