package mcpserver

// Input schemas, written to match what zod 4's toJSONSchema (draft-07) produces for the Node server.

type S = map[string]any

func with(s S, k string, v any) S {
	out := make(S, len(s)+1)
	for kk, vv := range s {
		out[kk] = vv
	}
	out[k] = v
	return out
}

func desc(s S, d string) S { return with(s, "description", d) }

func str() S                { return S{"type": "string"} }
func strMax(n int) S        { return S{"type": "string", "maxLength": n} }
func boolean() S            { return S{"type": "boolean"} }
func integer(lo, hi int) S  { return S{"type": "integer", "minimum": lo, "maximum": hi} }
func enum(vals ...string) S { return S{"type": "string", "enum": vals} }
func arr(items S) S         { return S{"type": "array", "items": items} }
func arrN(items S, lo, hi int) S {
	s := arr(items)
	if lo >= 0 {
		s["minItems"] = lo
	}
	if hi >= 0 {
		s["maxItems"] = hi
	}
	return s
}
func strOrNum() S { return S{"anyOf": []any{S{"type": "string"}, S{"type": "number"}}} }
func record() S {
	return S{"type": "object", "propertyNames": S{"type": "string"}, "additionalProperties": S{"type": "string"}}
}

type prop struct {
	name     string
	schema   S
	required bool
}

func opt(name string, s S) prop { return prop{name, s, false} }
func req(name string, s S) prop { return prop{name, s, true} }

func obj(props ...prop) S {
	p := S{}
	var required []string
	for _, x := range props {
		p[x.name] = x.schema
		if x.required {
			required = append(required, x.name)
		}
	}
	s := S{"type": "object", "properties": p}
	if len(required) > 0 {
		s["required"] = required
	}
	return s
}

func input(props ...prop) S {
	return with(obj(props...), "$schema", "http://json-schema.org/draft-07/schema#")
}

var kinds = []string{"person", "newsletter", "record", "update"}

var selectorSchema = desc(obj(
	opt("threadIds", desc(arrN(str(), -1, 5000), "Exact thread ids.")),
	opt("query", desc(strMax(1000), "A search in EchoMail syntax, e.g. `from:news@x.com before:30d`.")),
	opt("box", desc(str(), "Limit to one box: inbox, later, aside, snoozed, screener, spam, archive, trash, starred, sent, all.")),
	opt("limit", desc(integer(1, 5000), "At most this many threads (default and max 5000).")),
), "Which threads: give threadIds, or a query and/or box.")

var triageActionSchema = obj(
	req("type", enum("done", "inbox", "later", "aside", "snooze", "trash", "spam", "not_spam", "read", "unread", "star", "unstar", "labels", "category", "follow_up")),
	opt("until", desc(strOrNum(), "For snooze: ISO time or 3h / 2d / 1w.")),
	opt("add", desc(arr(str()), "For labels.")),
	opt("remove", desc(arr(str()), "For labels.")),
	opt("kind", desc(enum(kinds...), "For category.")),
	opt("forSender", desc(boolean(), "For category: also file this sender's future mail there.")),
	opt("days", desc(integer(0, 60), "For follow_up.")),
)

var ruleWhenSchema = obj(opt("from", str()), opt("to", str()), opt("subject", str()), opt("hasAttachment", boolean()), opt("list", str()))

// Annotations, exactly as the Node server declares them.
var (
	annRead  = S{"readOnlyHint": true, "openWorldHint": false}
	annWrite = S{"readOnlyHint": false, "destructiveHint": false, "openWorldHint": false}
)
