/* @ds-bundle: {"format":4,"namespace":"EchoMail","components":[{"name":"Icon"},{"name":"Button"},{"name":"IconButton"},{"name":"Kbd"},{"name":"Badge"},{"name":"Avatar"},{"name":"Input"},{"name":"Textarea"},{"name":"Select"},{"name":"Checkbox"},{"name":"RadioGroup"},{"name":"Switch"},{"name":"SegmentedControl"},{"name":"Tabs"},{"name":"Pills"},{"name":"TitleBar"},{"name":"Sidebar"},{"name":"AppShell"},{"name":"PaneHeader"},{"name":"MailRow"},{"name":"SectionHeader"},{"name":"MessageCard"},{"name":"AttachmentChip"},{"name":"RecipientChip"},{"name":"Composer"},{"name":"Menu"},{"name":"Tooltip"},{"name":"Dialog"},{"name":"Toast"},{"name":"CommandPalette"},{"name":"Banner"},{"name":"Progress"},{"name":"QuotaMeter"},{"name":"Skeleton"},{"name":"EmptyState"},{"name":"Card"},{"name":"StatTile"},{"name":"Table"},{"name":"ScreenerCard"},{"name":"CalendarCard"},{"name":"FeedItem"},{"name":"TriageBar"},{"name":"NoteCard"},{"name":"Dropzone"},{"name":"Steps"},{"name":"EchoLine"},{"name":"Shape"},{"name":"NewInboxSheet"}]} */
(function () {
  "use strict";
  var React = window.React;
  var h = React.createElement;
  var Fragment = React.Fragment;
  var useState = React.useState;
  var useEffect = React.useEffect;

  function cx() {
    var out = [];
    for (var i = 0; i < arguments.length; i++) { if (arguments[i]) out.push(arguments[i]); }
    return out.join(" ");
  }
  function useControl(value, defaultValue, onChange) {
    var s = useState(defaultValue);
    var controlled = value !== undefined;
    return [controlled ? value : s[0], function (v) { if (!controlled) s[1](v); if (onChange) onChange(v); }];
  }

  /* ---------------- icons (24px grid, 1.75 stroke) ---------------- */
  var I = {
    inbox: ["M22 12h-6l-2 3h-4l-2-3H2", "M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"],
    send: ["M22 2 11 13", "M22 2 15 22l-4-9-9-4 20-7z"],
    archive: ["M3 4h18v4H3z", "M5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8", "M10 12h4"],
    trash: ["M3 6h18", "M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6", "M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"],
    star: ["M12 2.5l2.94 5.96 6.56.95-4.75 4.63 1.12 6.54L12 17.5l-5.87 3.08 1.12-6.54L2.5 9.41l6.56-.95L12 2.5z"],
    draft: ["M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z", "M14 2v6h6"],
    spam: ["M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z", "M12 8v4", "M12 16h.01"],
    search: ["M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16z", "M21 21l-4.35-4.35"],
    plus: ["M12 5v14", "M5 12h14"],
    compose: ["M12 20h9", "M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"],
    reply: ["M9 17l-5-5 5-5", "M20 18v-2a4 4 0 0 0-4-4H4"],
    replyAll: ["M7 17l-5-5 5-5", "M12 17l-5-5 5-5", "M22 18v-2a4 4 0 0 0-4-4H7"],
    forward: ["M15 17l5-5-5-5", "M4 18v-2a4 4 0 0 1 4-4h12"],
    clock: ["M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z", "M12 6v6l4 2"],
    bell: ["M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9", "M10.3 21a1.94 1.94 0 0 0 3.4 0"],
    paperclip: ["M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"],
    at: ["M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8z", "M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8"],
    shield: ["M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"],
    shieldCheck: ["M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z", "M9 12l2 2 4-4"],
    mask: ["M9.88 9.88a3 3 0 1 0 4.24 4.24", "M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68", "M6.61 6.61A13.53 13.53 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61", "M2 2l20 20"],
    globe: ["M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z", "M2 12h20", "M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"],
    settings: ["M4 21v-7", "M4 10V3", "M12 21v-9", "M12 8V3", "M20 21v-5", "M20 12V3", "M1 14h6", "M9 8h6", "M17 16h6"],
    users: ["M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2", "M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z", "M22 21v-2a4 4 0 0 0-3-3.87", "M16 3.13a4 4 0 0 1 0 7.75"],
    megaphone: ["M3 11l18-5v12L3 14v-3z", "M11.6 16.8a3 3 0 1 1-5.8-1.6"],
    list: ["M8 6h13", "M8 12h13", "M8 18h13", "M3 6h.01", "M3 12h.01", "M3 18h.01"],
    chevronDown: ["M6 9l6 6 6-6"],
    chevronRight: ["M9 18l6-6-6-6"],
    chevronLeft: ["M15 18l-6-6 6-6"],
    chevronUp: ["M18 15l-6-6-6 6"],
    x: ["M18 6 6 18", "M6 6l12 12"],
    check: ["M20 6 9 17l-5-5"],
    more: ["M12 13a1 1 0 1 0 0-2 1 1 0 0 0 0 2z", "M19 13a1 1 0 1 0 0-2 1 1 0 0 0 0 2z", "M5 13a1 1 0 1 0 0-2 1 1 0 0 0 0 2z"],
    filter: ["M22 3H2l8 9.46V19l4 2v-8.54L22 3z"],
    tag: ["M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z", "M7 7h.01"],
    calendar: ["M19 4H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2z", "M16 2v4", "M8 2v4", "M3 10h18"],
    command: ["M18 3a3 3 0 0 0-3 3v12a3 3 0 0 0 3 3 3 3 0 0 0 3-3 3 3 0 0 0-3-3H6a3 3 0 0 0-3 3 3 3 0 0 0 3 3 3 3 0 0 0 3-3V6a3 3 0 0 0-3-3 3 3 0 0 0-3 3 3 3 0 0 0 3 3h12a3 3 0 0 0 3-3 3 3 0 0 0-3-3z"],
    keyboard: ["M20 5H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2z", "M6 9h.01", "M10 9h.01", "M14 9h.01", "M18 9h.01", "M7 15h10"],
    upload: ["M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4", "M17 8l-5-5-5 5", "M12 3v12"],
    download: ["M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4", "M7 10l5 5 5-5", "M12 15V3"],
    copy: ["M20 9h-9a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2v-9a2 2 0 0 0-2-2z", "M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"],
    refresh: ["M21 12a9 9 0 0 1-15 6.7L3 16", "M3 12a9 9 0 0 1 15-6.7L21 8", "M21 3v5h-5", "M3 21v-5h5"],
    lock: ["M19 11H5a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7a2 2 0 0 0-2-2z", "M7 11V7a5 5 0 0 1 10 0v4"],
    mail: ["M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z", "M22 6l-10 7L2 6"],
    newspaper: ["M4 22h16a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2H8a2 2 0 0 0-2 2v16a2 2 0 0 1-2 2zm0 0a2 2 0 0 1-2-2v-9c0-1.1.9-2 2-2h2", "M18 14h-8", "M15 18h-5", "M10 6h8v4h-8z"],
    receipt: ["M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1z", "M16 8h-6", "M16 12H8", "M13 16H8"],
    layers: ["M12 2 2 7l10 5 10-5-10-5z", "M2 17l10 5 10-5", "M2 12l10 5 10-5"],
    zap: ["M13 2 3 14h9l-1 8 10-12h-9l1-8z"],
    minus: ["M5 12h14"],
    square: ["M6 6h12v12H6z"],
    sun: ["M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8z", "M12 2v2", "M12 20v2", "M4.93 4.93l1.41 1.41", "M17.66 17.66l1.41 1.41", "M2 12h2", "M20 12h2", "M6.34 17.66l-1.41 1.41", "M19.07 4.93l-1.41 1.41"],
    moon: ["M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9z"],
    monitor: ["M20 3H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2z", "M8 21h8", "M12 17v4"],
    userCheck: ["M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2", "M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z", "M16 11l2 2 4-4"],
    userX: ["M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2", "M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z", "M17 8l5 5", "M22 8l-5 5"],
    bookmark: ["M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"],
    replyLater: ["M9 14 4 9l5-5", "M4 9h10.5a5.5 5.5 0 0 1 0 11H11"],
    pin: ["M12 17v5", "M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"],
    image: ["M19 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2z", "M9 11a2 2 0 1 0 0-4 2 2 0 0 0 0 4z", "M21 15l-5-5L5 21"],
    type: ["M4 7V4h16v3", "M9 20h6", "M12 4v16"],
    link: ["M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71", "M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"],
    chart: ["M12 20V10", "M18 20V4", "M6 20v-4"],
    external: ["M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6", "M15 3h6v6", "M10 14 21 3"],
    eye: ["M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7z", "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z"],
    arrowRight: ["M5 12h14", "M12 5l7 7-7 7"],
    sidebar: ["M19 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2z", "M9 3v18"],
    note: ["M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"],
    hash: ["M4 9h16", "M4 15h16", "M10 3 8 21", "M16 3l-2 18"],
    expand: ["M8 3H5a2 2 0 0 0-2 2v3", "M21 8V5a2 2 0 0 0-2-2h-3", "M3 16v3a2 2 0 0 0 2 2h3", "M16 21h3a2 2 0 0 0 2-2v-3"],
    focus: ["M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z", "M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8z"],
    alert: ["M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z", "M12 9v4", "M12 17h.01"],
    info: ["M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z", "M12 16v-4", "M12 8h.01"],
    bold: ["M6 4h8a4 4 0 0 1 0 8H6z", "M6 12h9a4 4 0 0 1 0 8H6z"],
    italic: ["M19 4h-9", "M14 20H5", "M15 4 9 20"],
    listOrdered: ["M10 6h11", "M10 12h11", "M10 18h11", "M4 6h1v4", "M4 10h2", "M6 18H4c0-1 2-2 2-3s-1-1.5-2-1"],
    template: ["M3 3h18v6H3z", "M3 13h8v8H3z", "M15 13h6v8h-6z"],
    smile: ["M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z", "M8 14s1.5 2 4 2 4-2 4-2", "M9 9h.01", "M15 9h.01"],
    grip: ["M9 6h.01", "M9 12h.01", "M9 18h.01", "M15 6h.01", "M15 12h.01", "M15 18h.01"],
    phone: ["M7 2h10a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z", "M12 18h.01"],
    flask: ["M9 3h6", "M10 3v6L4 20a1 1 0 0 0 .9 1.5h14.2A1 1 0 0 0 20 20l-6-11V3"],
    key: ["M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.78 7.78 5.5 5.5 0 0 1 7.78-7.78zm0 0L15.5 7.5m0 0 3 3L22 7l-3-3m-3.5 3.5L19 4"],
    server: ["M20 2H4a2 2 0 0 0-2 2v4a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2z", "M20 14H4a2 2 0 0 0-2 2v4a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-4a2 2 0 0 0-2-2z", "M6 6h.01", "M6 18h.01"]
  };

  function Icon(props) {
    var size = props.size || 16;
    var d = I[props.name] || I.mail;
    return h("svg", {
      className: cx("em-icon", props.filled && "is-filled", props.className),
      width: size, height: size, viewBox: "0 0 24 24", strokeWidth: props.strokeWidth || 1.75,
      "aria-hidden": props.label ? undefined : true, "aria-label": props.label, role: props.label ? "img" : undefined, style: props.style
    }, d.map(function (p, i) { return h("path", { key: i, d: p }); }));
  }

  /* ---------------- primitives ---------------- */
  function Kbd(props) {
    if (props.keys) {
      var parts = [];
      props.keys.forEach(function (k, i) {
        if (k === "then") parts.push(h("span", { key: i, className: "em-keys-then" }, "then"));
        else parts.push(h("kbd", { key: i, className: "em-kbd" }, k));
      });
      return h("span", { className: cx("em-keys", props.className) }, parts);
    }
    return h("kbd", { className: cx("em-kbd", props.className) }, props.children);
  }

  function Button(props) {
    var variant = props.variant || "secondary";
    var size = props.size || "md";
    var rest = Object.assign({}, props);
    ["variant", "size", "icon", "iconRight", "kbd", "loading", "block", "className", "children"].forEach(function (k) { delete rest[k]; });
    var iconSize = size === "sm" ? 14 : 16;
    return h("button", Object.assign({ type: "button" }, rest, {
      className: cx("em-btn", "em-btn-" + variant, size !== "md" && "em-btn-" + size, props.block && "em-btn-block", props.className),
      disabled: props.disabled || props.loading
    }),
      props.loading ? h("span", { className: "em-spinner" }) : props.icon ? h(Icon, { name: props.icon, size: iconSize }) : null,
      props.children,
      props.iconRight ? h(Icon, { name: props.iconRight, size: iconSize }) : null,
      props.kbd ? h(Kbd, typeof props.kbd === "string" ? { children: props.kbd } : { keys: props.kbd }) : null
    );
  }

  function IconButton(props) {
    var size = props.size || "md";
    var rest = Object.assign({}, props);
    ["icon", "label", "size", "active", "filled", "className", "tone"].forEach(function (k) { delete rest[k]; });
    return h("button", Object.assign({ type: "button", title: props.label, "aria-label": props.label, "aria-pressed": props.active }, rest, {
      className: cx("em-iconbtn", size !== "md" && "em-iconbtn-" + size, props.active && "is-active", props.tone === "star" && "is-star", props.className)
    }), h(Icon, { name: props.icon, size: size === "xs" ? 14 : 16, filled: props.filled }));
  }

  function Badge(props) {
    return h("span", { className: cx("em-badge", "em-badge-" + (props.tone || "neutral"), props.dot && "em-badge-dot", props.className) },
      props.icon ? h(Icon, { name: props.icon, size: 12, strokeWidth: 2 }) : null, props.children);
  }

  var TONES = ["accent", "receipt", "alias", "newsletter", "success", "warning"];
  function toneFor(name) {
    var n = 0; var s = String(name || "");
    for (var i = 0; i < s.length; i++) n = (n * 31 + s.charCodeAt(i)) >>> 0;
    return TONES[n % TONES.length];
  }
  function initials(name) {
    var parts = String(name || "?").replace(/[^A-Za-z0-9 ]/g, " ").trim().split(/\s+/);
    return ((parts[0] || "?")[0] + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
  }
  function Avatar(props) {
    var size = props.size || 32;
    return h("span", { className: cx("em-avatar", "em-av-" + (props.tone || toneFor(props.name)), props.className), style: { "--s": size + "px" }, title: props.name, "aria-label": props.name, role: "img" },
      props.icon ? h(Icon, { name: props.icon, size: Math.round(size * 0.5) }) : initials(props.name),
      props.online ? h("span", { className: "em-avatar-status" }) : null);
  }
  function AvatarStack(props) {
    return h("span", { className: "em-avatar-stack" }, (props.names || []).map(function (n) { return h(Avatar, { key: n, name: n, size: props.size || 22 }); }));
  }

  /* ---------------- forms ---------------- */
  function Field(props) {
    return h("label", { className: cx("em-field", props.className), htmlFor: props.id, style: props.style },
      props.label ? h("span", { className: "em-field-label" }, props.label) : null,
      props.children,
      props.error ? h("span", { className: "em-field-error" }, h(Icon, { name: "alert", size: 13 }), props.error) : props.hint ? h("span", { className: "em-field-hint" }, props.hint) : null);
  }

  function Input(props) {
    var rest = Object.assign({}, props);
    ["label", "hint", "error", "icon", "kbd", "trailing", "size", "variant", "mono", "className", "focused", "style"].forEach(function (k) { delete rest[k]; });
    var box = h("div", { className: cx("em-input", props.size === "sm" && "em-input-sm", props.variant === "ghost" && "em-input-ghost", props.mono && "em-input-mono", props.error && "is-invalid", props.focused && "is-focused") },
      props.icon ? h(Icon, { name: props.icon, size: 15 }) : null,
      h("input", Object.assign({ type: "text" }, rest)),
      props.trailing || null,
      props.kbd ? h(Kbd, { keys: props.kbd }) : null);
    if (!props.label && !props.hint && !props.error) return h("div", { className: props.className, style: props.style }, box);
    return h(Field, { label: props.label, hint: props.hint, error: props.error, id: props.id, className: props.className, style: props.style }, box);
  }

  function Textarea(props) {
    var rest = Object.assign({}, props);
    ["label", "hint", "error", "className"].forEach(function (k) { delete rest[k]; });
    return h(Field, { label: props.label, hint: props.hint, error: props.error, id: props.id, className: props.className },
      h("div", { className: "em-textarea" }, h("textarea", Object.assign({ rows: 4 }, rest))));
  }

  function Menu(props) {
    return h("div", { className: cx("em-menu", props.className), role: "menu", style: Object.assign({ width: props.width }, props.style) },
      (props.items || []).map(function (it, i) {
        if (it.type === "separator") return h("div", { key: i, className: "em-menu-sep", role: "separator" });
        if (it.type === "label") return h("div", { key: i, className: "em-menu-label em-label-caps" }, it.label);
        return h("div", {
          key: i, role: "menuitem", tabIndex: -1,
          className: cx("em-menu-item", it.active && "is-active", it.danger && "is-danger"),
          onClick: function () { if (it.onSelect) it.onSelect(); if (props.onSelect) props.onSelect(it); }
        },
          props.checkable ? h("span", { className: "em-menu-check" }, it.checked ? h(Icon, { name: "check", size: 14, strokeWidth: 2.25 }) : null) : null,
          it.icon ? h(Icon, { name: it.icon, size: 15 }) : it.avatar ? h(Avatar, { name: it.avatar, size: 20 }) : null,
          h("span", null, it.label),
          it.hint || it.kbd ? h("span", { className: "em-menu-right" }, it.hint ? h("span", null, it.hint) : null, it.kbd ? h(Kbd, { keys: it.kbd }) : null) : null);
      }));
  }

  function Select(props) {
    var opts = props.options || [];
    var ctl = useControl(props.value, props.defaultValue !== undefined ? props.defaultValue : (opts[0] && opts[0].value), props.onChange);
    var openS = useState(!!props.open);
    var open = openS[0];
    var current = opts.filter(function (o) { return o.value === ctl[0]; })[0] || opts[0] || {};
    var trigger = h("div", { className: cx("em-select", props.size === "sm" && "em-select-sm", props.variant === "ghost" && "em-select-ghost", props.className), style: props.style },
      h("button", { type: "button", className: "em-select-trigger", "aria-haspopup": "listbox", "aria-expanded": open, id: props.id, onClick: function () { openS[1](!open); } },
        current.icon ? h(Icon, { name: current.icon, size: 15, className: "em-muted" }) : current.avatar ? h(Avatar, { name: current.avatar, size: 20 }) : null,
        h("span", { className: "em-ellipsis" }, props.prefix ? h("span", { className: "em-subtle" }, props.prefix + " ") : null, current.label || props.placeholder),
        h(Icon, { name: "chevronDown", size: 14, className: "em-chev" })),
      open ? h("div", { className: cx("em-select-pop", props.up && "is-up") },
        h(Menu, {
          checkable: true, width: props.menuWidth,
          items: opts.map(function (o) { return { label: o.label, icon: o.icon, avatar: o.avatar, hint: o.hint, checked: o.value === ctl[0], active: o.value === ctl[0], onSelect: function () { ctl[1](o.value); openS[1](false); } }; })
        })) : null);
    if (!props.label) return trigger;
    return h(Field, { label: props.label, hint: props.hint }, trigger);
  }

  function Checkbox(props) {
    var ctl = useControl(props.checked, !!props.defaultChecked, props.onChange);
    return h("label", { className: cx("em-check", ctl[0] && "is-on", props.className) },
      h("input", { type: "checkbox", checked: ctl[0], onChange: function (e) { ctl[1](e.target.checked); }, id: props.id }),
      h("span", { className: "em-check-box" }, h(Icon, { name: "check", size: 12, strokeWidth: 3 })),
      props.label ? h("span", null, props.label, props.description ? h("span", { className: "em-check-desc" }, props.description) : null) : null);
  }

  function RadioGroup(props) {
    var opts = props.options || [];
    var ctl = useControl(props.value, props.defaultValue !== undefined ? props.defaultValue : (opts[0] && opts[0].value), props.onChange);
    return h("div", { className: "em-radio-group", role: "radiogroup" }, opts.map(function (o) {
      var on = o.value === ctl[0];
      return h("label", { key: o.value, className: cx("em-check", on && "is-on") },
        h("input", { type: "radio", name: props.name || "radio", checked: on, onChange: function () { ctl[1](o.value); } }),
        h("span", { className: "em-radio-dot" }),
        h("span", null, o.label, o.description ? h("span", { className: "em-check-desc" }, o.description) : null));
    }));
  }

  function Switch(props) {
    var ctl = useControl(props.checked, !!props.defaultChecked, props.onChange);
    return h("label", { className: cx("em-switch-wrap", ctl[0] && "is-on", props.className), style: props.style },
      props.label ? h("span", { className: "em-switch-text" }, h("div", { className: "em-switch-label" }, props.label), props.description ? h("div", { className: "em-switch-desc" }, props.description) : null) : null,
      h("input", { type: "checkbox", role: "switch", checked: ctl[0], "aria-checked": ctl[0], "aria-label": props.label ? undefined : props.ariaLabel || "Toggle", onChange: function (e) { ctl[1](e.target.checked); }, id: props.id }),
      h("span", { className: "em-switch" }, h("span", { className: "em-switch-knob" })));
  }

  function SegmentedControl(props) {
    var opts = props.options || [];
    var ctl = useControl(props.value, props.defaultValue !== undefined ? props.defaultValue : (opts[0] && opts[0].value), props.onChange);
    return h("div", { className: cx("em-seg", props.block && "em-seg-block", props.className), role: "tablist" }, opts.map(function (o) {
      var on = o.value === ctl[0];
      return h("button", { key: o.value, type: "button", role: "tab", "aria-selected": on, className: cx("em-seg-item", on && "is-active"), onClick: function () { ctl[1](o.value); } },
        o.icon ? h(Icon, { name: o.icon, size: 14 }) : null, o.label);
    }));
  }

  function Tabs(props) {
    var items = props.items || [];
    var ctl = useControl(props.value, props.defaultValue !== undefined ? props.defaultValue : (items[0] && items[0].value), props.onChange);
    return h("div", { className: cx("em-tabs", props.className), role: "tablist" }, items.map(function (t) {
      var on = t.value === ctl[0];
      return h("button", { key: t.value, type: "button", role: "tab", "aria-selected": on, className: cx("em-tab", on && "is-active"), style: null, onClick: function () { ctl[1](t.value); } },
        t.icon ? h(Icon, { name: t.icon, size: 15 }) : null, t.label, t.count != null ? h("span", { className: "em-count" }, t.count) : null);
    }), props.right ? h("div", { style: { marginLeft: "auto", alignSelf: "center", display: "flex", gap: 4 } }, props.right) : null);
  }

  function Pills(props) {
    var items = props.items || [];
    var ctl = useControl(props.value, props.defaultValue !== undefined ? props.defaultValue : (items[0] && items[0].value), props.onChange);
    return h("div", { className: cx("em-pills", props.className), role: "tablist" }, items.map(function (t) {
      var on = t.value === ctl[0];
      return h("button", { key: t.value, type: "button", role: "tab", "aria-selected": on, className: cx("em-pill", on && "is-active"), onClick: function () { ctl[1](t.value); } },
        t.icon ? h(Icon, { name: t.icon, size: 14 }) : null, t.label, t.count != null ? h("span", { className: "em-pill-count" }, t.count) : null);
    }), props.right ? h("div", { style: { marginLeft: "auto", display: "flex", gap: 4, alignItems: "center" } }, props.right) : null);
  }

  /* ---------------- feedback ---------------- */
  function Tooltip(props) {
    return h("span", { className: "em-tooltip", role: "tooltip" }, props.label, props.kbd ? h(Kbd, { keys: props.kbd }) : null);
  }

  function Banner(props) {
    var tone = props.tone || "info";
    var icon = props.icon || { info: "info", warning: "alert", danger: "alert", success: "shieldCheck", alias: "mask" }[tone] || "info";
    return h("div", { className: cx("em-banner", "em-banner-" + tone, props.className), role: tone === "danger" ? "alert" : "status", style: props.style },
      h(Icon, { name: icon, size: 16 }),
      h("div", { className: "em-grow" }, props.title ? h("div", { className: "em-banner-title" }, props.title) : null, props.children ? h("div", { className: "em-banner-text" }, props.children) : null),
      props.action || null);
  }

  function Progress(props) {
    var v = Math.max(0, Math.min(100, props.value || 0));
    return h("div", { className: cx("em-progress", props.tone && "is-" + props.tone, props.size === "sm" && "em-progress-sm", props.className), role: "progressbar", "aria-valuenow": v, "aria-valuemin": 0, "aria-valuemax": 100, style: props.style },
      h("div", { className: "em-progress-bar", style: { width: v + "%" } }));
  }

  function QuotaMeter(props) {
    var used = props.used != null ? props.used : 64, limit = props.limit || 100;
    var pct = Math.round(used / limit * 100);
    var tone = pct >= 90 ? "danger" : pct >= 75 ? "warning" : null;
    return h("div", { className: "em-quota" },
      h("div", { className: "em-quota-top" }, h("span", null, props.label || "Sent & received today"), h("span", { className: "em-quota-num" }, used + " / " + limit)),
      h(Progress, { value: pct, tone: tone, size: "sm" }),
      h("div", { className: "em-quota-top" }, h("span", null, props.plan || "Resend Free"), h("span", { className: "em-mono", style: { fontSize: 11 } }, "resets in " + (props.resetsIn || "6h 12m"))));
  }

  function Skeleton(props) {
    return h("span", { className: "em-skel", style: { width: props.width || "100%", height: props.height || 12, borderRadius: props.radius } });
  }

  function EmptyState(props) {
    return h("div", { className: cx("em-empty", props.className) },
      props.rings ? h("div", { className: "em-rings" }, h("span"), h("span"), h("span"), h("div", { className: "em-rings-core" }, h(Icon, { name: props.icon || "check", size: 28, strokeWidth: 2 })))
        : h("div", { className: "em-empty-ic" }, h(Icon, { name: props.icon || "inbox", size: 22 })),
      h("div", { className: "em-empty-title" }, props.title),
      props.text ? h("div", { className: "em-empty-text" }, props.text) : null,
      props.action ? h("div", { className: "em-row-flex", style: { marginTop: 8 } }, props.action) : null);
  }

  function Toast(props) {
    return h("div", { className: "em-toast", role: "status" },
      props.icon ? h(Icon, { name: props.icon, size: 16 }) : null,
      h("span", { className: "em-toast-msg" }, props.message),
      props.kbd ? h(Kbd, { keys: props.kbd }) : null,
      props.action ? h("button", { type: "button", className: "em-toast-action", onClick: props.onAction }, props.action, props.actionKbd ? h(Kbd, { keys: props.actionKbd }) : null) : null,
      props.dismissible ? h("button", { type: "button", className: "em-toast-action", "aria-label": "Dismiss", style: { padding: "0 6px", background: "transparent" } }, h(Icon, { name: "x", size: 14 })) : null,
      props.countdown ? h("span", { className: "em-toast-bar" }) : null);
  }

  function Dialog(props) {
    var box = h("div", { className: "em-dialog", role: "dialog", "aria-modal": true, style: { width: props.width } },
      h("div", { className: "em-dialog-head" },
        props.icon ? h("div", { className: "em-empty-ic", style: { width: 36, height: 36, borderRadius: 10, margin: 0, color: undefined } }, h(Icon, { name: props.icon, size: 18 })) : null,
        h("div", { className: "em-grow" }, h("h2", { className: "em-h-title", style: { fontSize: 16 } }, props.title), props.description ? h("p", { className: "em-dialog-desc" }, props.description) : null),
        h(IconButton, { icon: "x", label: "Close", size: "sm" })),
      props.children,
      props.footer ? h("div", { className: "em-dialog-foot" }, props.footer) : null);
    if (props.inline) return box;
    return h("div", { className: cx("em-overlay", "is-center") }, box);
  }

  function CommandPalette(props) {
    var groups = props.groups || [];
    var box = h("div", { className: "em-cmdk", role: "dialog", "aria-label": "Command palette" },
      h("div", { className: "em-cmdk-input" }, h(Icon, { name: "search", size: 18 }), h("input", { placeholder: "Search mail, people, or type a command", defaultValue: props.query || "", "aria-label": "Command" }), h(Kbd, null, "esc")),
      h("div", { className: "em-cmdk-list" }, groups.map(function (g, gi) {
        return h(Fragment, { key: gi },
          h("div", { className: "em-cmdk-group em-label-caps" }, g.label),
          g.items.map(function (it, i) {
            return h("div", { key: i, className: cx("em-cmdk-item", it.active && "is-active"), role: "option", "aria-selected": !!it.active },
              it.avatar ? h(Avatar, { name: it.avatar, size: 26 }) : h("span", { className: "em-cmdk-ic" }, h(Icon, { name: it.icon || "arrowRight", size: 15 })),
              h("span", null, it.label), it.hint ? h("span", { className: "em-cmdk-hint" }, it.hint) : null,
              it.kbd ? h(Kbd, { keys: it.kbd }) : null);
          }));
      })),
      h("div", { className: "em-cmdk-foot" },
        h("span", null, h(Kbd, { keys: ["↑", "↓"] }), "Navigate"), h("span", null, h(Kbd, null, "↵"), "Run"), h("span", null, h(Kbd, null, "tab"), "Filter by type"),
        h("span", { style: { marginLeft: "auto" } }, h(Kbd, null, "?"), "All shortcuts")));
    if (props.inline) return box;
    return h("div", { className: "em-overlay" }, box);
  }

  /* ---------------- data display ---------------- */
  function Card(props) {
    return h("div", { className: cx("em-card", props.raised && "is-raised", props.selectable && "is-selectable", props.selected && "is-selected", props.className), style: props.style, onClick: props.onClick },
      props.title || props.actions ? h("div", { className: cx("em-card-head", props.children && props.divider !== false && "has-border") },
        props.icon ? h("div", { className: "em-cmdk-ic", style: { width: 30, height: 30 } }, h(Icon, { name: props.icon, size: 15 })) : null,
        h("div", { className: "em-grow" }, h("div", { className: "em-card-title" }, props.title), props.description ? h("div", { className: "em-card-desc" }, props.description) : null),
        props.actions || null) : null,
      props.children ? h("div", { className: cx("em-card-body", props.flush && "is-flush") }, props.children) : null,
      props.footer ? h("div", { className: "em-card-foot" }, props.footer) : null);
  }

  function StatTile(props) {
    return h(Card, { className: props.className, style: props.style },
      h("div", { className: "em-stat", style: { padding: 0 } },
        h("div", { className: "em-stat-label" }, props.icon ? h(Icon, { name: props.icon, size: 14 }) : null, props.label),
        h("div", { className: "em-stat-value" }, props.value),
        props.delta ? h("div", { className: cx("em-stat-delta", props.trend === "up" && "is-up", props.trend === "down" && "is-down") }, props.delta) : null));
  }

  function Table(props) {
    var cols = props.columns || [];
    return h("table", { className: "em-table" },
      h("thead", null, h("tr", null, cols.map(function (c) { return h("th", { key: c.key, className: c.align === "right" ? "is-right" : undefined, style: { width: c.width } }, c.label); }))),
      h("tbody", null, (props.rows || []).map(function (r, i) {
        return h("tr", { key: r.id || i }, cols.map(function (c) {
          return h("td", { key: c.key, className: cx(c.align === "right" && "is-right", c.num && "is-num", c.muted && "is-muted") }, c.render ? c.render(r) : r[c.key]);
        }));
      })));
  }

  function Steps(props) {
    var steps = props.steps || []; var cur = props.current || 0; var out = [];
    steps.forEach(function (s, i) {
      if (i > 0) out.push(h("span", { key: "l" + i, className: cx("em-step-line", i <= cur && "is-done") }));
      out.push(h("span", { key: i, className: cx("em-step", i < cur && "is-done", i === cur && "is-current") },
        h("span", { className: "em-step-n" }, i < cur ? h(Icon, { name: "check", size: 12, strokeWidth: 3 }) : i + 1), s));
    });
    return h("div", { className: "em-steps", "aria-label": "Progress" }, out);
  }

  function Dropzone(props) {
    return h("div", { className: cx("em-drop", props.over && "is-over") },
      h("div", { className: "em-empty-ic", style: { margin: 0 } }, h(Icon, { name: props.icon || "upload", size: 22 })),
      h("div", { className: "em-empty-title", style: { fontSize: 14 } }, props.title || "Drop files here"),
      h("div", { className: "em-empty-text" }, props.text),
      props.action || null);
  }

  /* ---------------- app chrome ---------------- */
  function TitleBar(props) {
    return h("header", { className: "em-titlebar" },
      h(IconButton, { icon: "sidebar", label: "Toggle sidebar", size: "sm" }),
      h("span", { className: "em-wordmark" }, "EchoMail"),
      h("div", { className: "em-titlebar-center" },
        h("button", { type: "button", className: "em-search-trigger", onClick: props.onSearch }, h(Icon, { name: "search", size: 14 }), h("span", null, props.searchLabel || "Search mail or run a command"), h(Kbd, { keys: ["Ctrl", "K"] }))),
      h("span", { className: cx("em-sync", props.syncing && "is-syncing") }, props.syncing ? "Syncing" : "Up to date"),
      h(IconButton, { icon: "bell", label: "Notifications", size: "sm" }),
      h("div", { className: "em-winctl" },
        h("button", { type: "button", className: "em-winbtn", "aria-label": "Minimize" }, h(Icon, { name: "minus", size: 14 })),
        h("button", { type: "button", className: "em-winbtn", "aria-label": "Maximize" }, h(Icon, { name: "square", size: 12 })),
        h("button", { type: "button", className: "em-winbtn is-close", "aria-label": "Close" }, h(Icon, { name: "x", size: 14 }))));
  }

  var NAV = [
    { key: "inbox", icon: "inbox", label: "Inbox", count: 12, unread: true, kbd: ["G", "I"] },
    { key: "later", icon: "replyLater", label: "Reply later", count: 3 },
    { key: "aside", icon: "bookmark", label: "Set aside", count: 2 },
    { key: "snoozed", icon: "clock", label: "Snoozed", count: 4 },
    { key: "screener", icon: "userCheck", label: "Screener", count: 5, unread: true },
    { key: "drafts", icon: "draft", label: "Drafts", count: 2 },
    { key: "sent", icon: "send", label: "Sent" },
    { key: "scheduled", icon: "calendar", label: "Scheduled", count: 1 },
    { key: "archive", icon: "archive", label: "Archive" },
    { key: "spam", icon: "spam", label: "Spam", count: 3 },
    { key: "trash", icon: "trash", label: "Trash" }
  ];
  var INBOXES = [
    { key: "me", label: "me@halcyon.dev", color: "var(--ink)", count: 8, unread: true },
    { key: "support", label: "support@halcyon.dev", color: "var(--ink-soft)", count: 4, unread: true, team: ["Priya Raman", "Leo Brandt"] },
    { key: "billing", label: "billing@halcyon.dev", color: "var(--ink-soft)" }
  ];

  function SidebarItem(props) {
    return h("button", { type: "button", className: cx("em-side-item", props.active && "is-active", props.unread && "is-unread"), "aria-current": props.active ? "page" : undefined, onClick: props.onClick },
      props.dot ? h("span", { className: "em-side-dot", style: { background: props.dot } }) : h(Icon, { name: props.icon, size: 16 }),
      h("span", { className: "em-ellipsis" }, props.label),
      props.team ? h(AvatarStack, { names: props.team, size: 18 }) : null,
      props.count != null && !props.team ? h("span", { className: "em-side-count" }, props.count) : null);
  }

  function Sidebar(props) {
    var active = props.active || "inbox";
    var sel = useState(active); var cur = sel[0];
    useEffect(function () { sel[1](active); }, [active]);
    function item(it) { return h(SidebarItem, Object.assign({ key: it.key }, it, { active: cur === it.key, onClick: function () { sel[1](it.key); if (props.onNavigate) props.onNavigate(it.key); } })); }
    return h("nav", { className: "em-sidebar", "aria-label": "Mailboxes" },
      h("div", { className: "em-account" }, h(Avatar, { name: "Alex Morgan", size: 30 }),
        h("div", { className: "em-grow" }, h("div", { className: "em-account-name" }, "Alex Morgan"), h("div", { className: "em-account-mail em-ellipsis" }, "halcyon.dev · 3 inboxes")),
        h(Icon, { name: "chevronDown", size: 14, className: "em-subtle" })),
      h("div", { className: "em-compose-row" }, h(Button, { variant: "primary", icon: "compose", kbd: "C", block: true, style: { justifyContent: "flex-start" } }, "Compose")),
      h("div", { className: "em-sidebar-scroll" },
        NAV.slice(0, props.compact ? 6 : NAV.length).map(item),
        h("div", { className: "em-side-section" },
          h("div", { className: "em-side-title" }, h("span", { className: "em-label-caps" }, "Inboxes"), h(IconButton, { icon: "plus", label: "New address", size: "xs" })),
          INBOXES.map(function (b) { return item(Object.assign({}, b, { dot: b.color })); })),
        h("div", { className: "em-side-section" },
          h("div", { className: "em-side-title" }, h("span", { className: "em-label-caps" }, "Senders"), h(IconButton, { icon: "plus", label: "New inbox from sender (B)", size: "xs" })),
          item({ key: "northwind", icon: "users", label: "Northwind Studio", count: 6, unread: true }),
          item({ key: "okafor", icon: "at", label: "Daniel Okafor", count: 2 })),
        h("div", { className: "em-side-section" },
          h("div", { className: "em-side-title" }, h("span", { className: "em-label-caps" }, "Privacy")),
          item({ key: "aliases", icon: "mask", label: "Aliases", count: 23 }),
          item({ key: "domains", icon: "globe", label: "Domains", count: 2 })),
        h("div", { className: "em-side-section" },
          h("div", { className: "em-side-title" }, h("span", { className: "em-label-caps" }, "Audience")),
          item({ key: "broadcasts", icon: "megaphone", label: "Broadcasts" }),
          item({ key: "lists", icon: "users", label: "Lists", count: 4 })),
        h("div", { className: "em-side-section" }, item({ key: "import", icon: "download", label: "Import" }), item({ key: "settings", icon: "settings", label: "Settings" }))));
  }

  var DEFAULT_KEYS = [[["E"], "done"], [["L"], "later"], [["H"], "snooze"], [["R"], "reply"]];
  function EchoLine(props) {
    var keys = props.keys || DEFAULT_KEYS;
    return h("footer", { className: "em-echo", role: "status", "aria-live": "polite" },
      h("span", { className: "em-echo-mode" }, props.mode || "Inbox"),
      props.message ? h("span", { className: "em-echo-say" }, props.message) : null,
      props.undo ? h("span", { className: "em-echo-hint" }, h(Kbd, { keys: ["Z"] }), "undo") : null,
      h("span", { className: "em-grow" }),
      keys.map(function (k, i) { return h("span", { key: i, className: "em-echo-hint" }, h(Kbd, { keys: k[0] }), k[1]); }),
      props.live === false ? null : h("span", { className: "em-echo-live" }, props.liveLabel || "Live"));
  }

  function Shape(props) {
    var kind = { people: "pe", newsletter: "nl", record: "rc", receipt: "rc", update: "up" }[props.kind] || "pe";
    return h("i", { className: cx("em-shape", "em-shape-" + kind, props.read && "is-read", props.className), role: props.label ? "img" : undefined, "aria-label": props.label, "aria-hidden": props.label ? undefined : true });
  }

  function NewInboxSheet(props) {
    var ctl = useControl(props.value, props.defaultValue || (props.sharedProvider ? "address" : "domain"), props.onChange);
    var opts = [
      { value: "domain", key: "1", title: "Everyone at " + props.domain, note: props.domainCount, disabled: props.sharedProvider },
      { value: "address", key: "2", title: "Only " + props.address, note: props.addressCount }
    ];
    return h("div", { className: "em-dialog em-newinbox", role: "dialog", "aria-label": "New inbox from sender" },
      h("div", { className: "em-row-flex" }, h(Avatar, { name: props.name, size: 30 }),
        h("div", { className: "em-grow" }, h("div", { className: "em-card-title" }, "New inbox from " + props.name), h("div", { className: "em-mono em-subtle", style: { fontSize: 11 } }, props.address)),
        h(Kbd, null, "Esc")),
      h("div", { className: "em-label-caps", style: { marginTop: 6 } }, "Collect mail from"),
      h("div", { className: "em-col-flex" }, opts.map(function (o) {
        return h("button", { key: o.value, type: "button", disabled: o.disabled, className: cx("em-opt", ctl[0] === o.value && "is-on"), onClick: function () { ctl[1](o.value); } },
          h("span", { className: "em-opt-dot" }), h("span", { className: "em-opt-title" }, o.title), h(Kbd, null, o.key),
          h("span"), h("span", { className: "em-opt-note" }, o.disabled ? "Shared providers can only be matched by full address" : o.note), h("span"));
      })),
      h(Input, { label: "Name", defaultValue: ctl[0] === "domain" ? props.company : props.name, kbd: ["Tab"] }),
      h(Switch, { label: "Also keep them in the main inbox", defaultChecked: true }),
      h(Switch, { label: "Include my replies", defaultChecked: true }),
      h("div", { className: "em-dialog-foot" }, h("span", { className: "em-grow em-subtle", style: { fontSize: 12.5, alignSelf: "center" } }, "Appears under Senders in the sidebar."), h(Button, { variant: "primary", kbd: "↵" }, "Create inbox")));
  }

  function AppShell(props) {
    return h("div", { className: "em-app" },
      h(TitleBar, { syncing: props.syncing }),
      h("div", { className: cx("em-app-body", props.sidebar === false && "no-sidebar") },
        props.sidebar === false ? null : h(Sidebar, { active: props.active }),
        h("main", { className: "em-main" }, props.children)),
      h(EchoLine, props.echo || { mode: props.mode || "Inbox" }),
      props.overlay || null);
  }

  function PaneHeader(props) {
    return h("div", { className: cx("em-pane-head", props.border && "has-border") },
      props.icon ? h(Icon, { name: props.icon, size: 18, className: "em-muted" }) : null,
      h("div", { className: "em-grow" }, h("div", { className: "em-pane-title" }, props.title), props.subtitle ? h("div", { className: "em-pane-sub" }, props.subtitle) : null),
      props.children);
  }

  /* ---------------- mail ---------------- */
  var CAT = {
    people: { tone: "accent", label: "People" },
    newsletter: { tone: "newsletter", label: "Newsletter", icon: "newspaper" },
    receipt: { tone: "receipt", label: "Receipt", icon: "receipt" },
    notification: { tone: "neutral", label: "Update", icon: "bell" }
  };

  function MailRow(props) {
    var m = props;
    var hover = h("div", { className: "em-mrow-actions" },
      h(IconButton, { icon: "check", label: "Done (E)", size: "sm" }), h(IconButton, { icon: "replyLater", label: "Reply later (L)", size: "sm" }),
      h(IconButton, { icon: "clock", label: "Snooze (H)", size: "sm" }), h(IconButton, { icon: "more", label: "More", size: "sm" }));
    var badges = (m.badges || []).map(function (b, i) { return h(Badge, { key: i, tone: b.tone, icon: b.icon }, b.label); });
    var cls = cx("em-mrow", m.layout === "line" && "is-line", !m.unread && "is-read", m.selected && "is-selected", m.focused && "is-focused", m.showActions && "show-actions");
    var style = m.index != null ? { animationDelay: (m.index * 24) + "ms" } : null;
    if (m.layout === "line") {
      return h("div", { className: cls, onClick: m.onClick, style: style, role: "row", "aria-selected": !!m.selected },
        m.unread ? h("span", { className: "em-mrow-unread", "aria-label": "Unread" }) : null,
        h(Avatar, { name: m.from, size: 26, tone: m.tone }),
        h("div", { className: "em-mrow-from" }, m.from, m.count ? h("span", { className: "em-mrow-n" }, m.count) : null),
        h("div", { className: "em-mrow-line" }, h("b", null, m.subject), h("span", null, m.snippet)),
        h("div", { className: "em-mrow-badges" }, m.attachments ? h(Icon, { name: "paperclip", size: 14, className: "em-subtle" }) : null, m.starred ? h(Icon, { name: "star", size: 14, filled: true, className: "em-mrow-star" }) : null, badges),
        h("div", { className: "em-mrow-time" }, m.time), hover);
    }
    return h("div", { className: cls, onClick: m.onClick, style: style, role: "row", "aria-selected": !!m.selected },
      m.unread ? h("span", { className: "em-mrow-unread", "aria-label": "Unread" }) : null,
      h(Avatar, { name: m.from, size: 34, tone: m.tone }),
      h("div", { className: "em-mrow-from" }, m.from, m.count ? h("span", { className: "em-mrow-n" }, m.count) : null),
      h("div", { className: "em-mrow-time" }, m.time),
      h("div", { className: "em-mrow-subject" }, m.subject),
      h("div", { className: "em-mrow-snippet" }, m.snippet),
      (m.badges && m.badges.length) || m.attachments || m.starred ? h("div", { className: "em-mrow-meta" },
        m.starred ? h(Icon, { name: "star", size: 13, filled: true, className: "em-mrow-star" }) : null,
        m.attachments ? h(Badge, { icon: "paperclip" }, m.attachments) : null, badges) : null,
      hover);
  }

  function SectionHeader(props) {
    var st = useState(!!props.collapsed);
    return h("div", { className: cx("em-section-head", st[0] && "is-collapsed"), onClick: function () { st[1](!st[0]); }, role: "button", "aria-expanded": !st[0] },
      h(Icon, { name: "chevronDown", size: 14, className: "em-chev" }),
      props.icon ? h(Icon, { name: props.icon, size: 15, style: { color: "var(--ink-soft)" } }) : null,
      h("span", { className: "em-section-name" }, props.label), h("span", { className: "em-count" }, props.count),
      st[0] && props.summary ? h("span", { className: "em-section-summary em-grow" }, props.summary) : h("span", { className: "em-grow" }),
      props.action ? h(Button, { variant: "ghost", size: "sm", icon: props.actionIcon || "check", onClick: function (e) { e.stopPropagation(); } }, props.action) : null);
  }

  function AttachmentChip(props) {
    var kind = (props.kind || String(props.name || "").split(".").pop() || "file").slice(0, 4);
    var tone = { pdf: "danger", png: "receipt", jpg: "receipt", ics: "accent", xlsx: "success", csv: "success", key: "newsletter", zip: "alias" }[kind] || "neutral";
    var bg = "var(--lift)";
    var fg = "var(--ink-soft)";
    return h("div", { className: "em-att", role: "button", tabIndex: 0, title: "Open " + props.name },
      h("span", { className: "em-att-kind", style: { background: bg, color: fg } }, kind),
      h("div", { style: { minWidth: 0 } }, h("div", { className: "em-att-name" }, props.name), h("div", { className: "em-att-size" }, props.size)),
      props.download ? h(IconButton, { icon: "download", label: "Save as", size: "xs", style: { marginLeft: 4 } }) : null);
  }

  function RecipientChip(props) {
    return h("span", { className: cx("em-chip", props.alias && "is-alias") },
      props.alias ? h(Icon, { name: "mask", size: 13 }) : h(Avatar, { name: props.name, size: 20 }),
      props.name || props.email,
      props.removable === false ? null : h("span", { className: "em-chip-x", "aria-label": "Remove" }, h(Icon, { name: "x", size: 12 })));
  }

  function MessageCard(props) {
    var m = props;
    if (m.collapsed) {
      return h("div", { className: "em-msg is-collapsed", role: "button", tabIndex: 0 },
        h("div", { className: "em-msg-head" }, h(Avatar, { name: m.from, size: 28 }), h("span", { className: "em-msg-name", style: { fontSize: 13 } }, m.from),
          h("span", { className: "em-msg-collapsed-snippet" }, m.snippet), h("span", { className: "em-msg-time" }, m.time)));
    }
    var body = Array.isArray(m.body) ? m.body.map(function (p, i) { return h("p", { key: i }, p); }) : m.body;
    return h("article", { className: "em-msg", style: m.style },
      h("div", { className: "em-msg-head" },
        h(Avatar, { name: m.from, size: 34 }),
        h("div", { className: "em-msg-who" }, h("div", { className: "em-msg-name" }, m.from, m.badge || null), h("div", { className: "em-msg-addr" }, m.email + "  →  " + (m.to || "me@halcyon.dev"))),
        h("span", { className: "em-msg-time" }, m.time),
        h(IconButton, { icon: "star", label: "Star", size: "sm", filled: m.starred, tone: m.starred ? "star" : undefined }),
        h(IconButton, { icon: "reply", label: "Reply (R)", size: "sm" }),
        h(IconButton, { icon: "more", label: "More", size: "sm" })),
      m.via ? h("div", { className: "em-via" }, h(Icon, { name: "mask", size: 14 }), "Received through alias ", h("span", { className: "em-mono" }, m.via)) : null,
      m.trackers ? h("div", { className: "em-privacy" }, h(Icon, { name: "shieldCheck", size: 14 }), h("span", { className: "em-grow" }, m.trackers + " trackers blocked · remote images hidden"), h(Button, { variant: "ghost", size: "sm" }, "Load images")) : null,
      h("div", { className: "em-msg-body" }, body),
      m.children || null,
      m.attachments && m.attachments.length ? h("div", { className: "em-msg-atts" }, m.attachments.map(function (a, i) { return h(AttachmentChip, Object.assign({ key: i, download: true }, a)); })) : null);
  }

  function Composer(props) {
    var p = props;
    var menuS = useState(!!p.sendMenuOpen);
    return h("section", { className: cx("em-composer", p.inline && "is-inline"), style: p.style, "aria-label": "Compose" },
      p.inline ? null : h("div", { className: "em-composer-head" }, h("span", { className: "em-composer-title" }, p.title || "New message"),
        h(IconButton, { icon: "minus", label: "Minimize", size: "sm" }), h(IconButton, { icon: "expand", label: "Full window", size: "sm" }), h(IconButton, { icon: "x", label: "Close", size: "sm" })),
      h("div", { className: "em-composer-row" }, h("span", { className: "em-composer-k" }, "From"),
        h(Select, { variant: "ghost", size: "sm", defaultValue: p.from || "me", options: [
          { value: "me", label: "Alex Morgan <me@halcyon.dev>" }, { value: "support", label: "Support <support@halcyon.dev>" }, { value: "alias", label: "quiet.fox.82@relay.halcyon.dev", icon: "mask" }] })),
      h("div", { className: "em-composer-row" }, h("span", { className: "em-composer-k" }, "To"),
        h("div", { className: "em-chips" }, (p.to || []).map(function (r, i) { return h(RecipientChip, { key: i, name: r }); }),
          h("input", { "aria-label": "Add recipient", placeholder: (p.to || []).length ? "" : "Name or email", style: { all: "unset", flex: 1, fontSize: 13, minWidth: 80 } })),
        h(Button, { variant: "ghost", size: "sm" }, "Cc Bcc")),
      h("div", { className: "em-composer-row" }, h("span", { className: "em-composer-k" }, "Subject"), h("input", { "aria-label": "Subject", defaultValue: p.subject || "", placeholder: "Subject", style: { all: "unset", flex: 1, fontSize: 13.5, fontWeight: 550 } })),
      h("div", { className: "em-composer-body" }, (p.body || []).map(function (b, i) { return h("p", { key: i }, b); }), h("span", { className: "em-caret" }),
        p.signature !== false ? h("div", { className: "em-composer-sig" }, "Alex Morgan · Halcyon") : null),
      h("div", { className: "em-composer-foot" },
        h("div", { className: "em-btn-split" },
          h(Button, { variant: "primary", icon: "send", kbd: ["Ctrl", "↵"] }, "Send"),
          h(Button, { variant: "primary", "aria-label": "Send options", onClick: function () { menuS[1](!menuS[0]); } }, h(Icon, { name: "chevronUp", size: 14 }))),
        menuS[0] ? h("div", { style: { position: "absolute", left: 12, bottom: 54, zIndex: 5 } }, h(Menu, { width: 260, items: [
          { type: "label", label: "Send later" }, { icon: "clock", label: "Tomorrow morning", hint: "Tue 8:00", active: true }, { icon: "clock", label: "Tomorrow afternoon", hint: "Tue 13:00" }, { icon: "calendar", label: "Monday morning", hint: "Mon 8:00" }, { icon: "calendar", label: "Pick date & time…" },
          { type: "separator" }, { icon: "bell", label: "Remind me if no reply", hint: "3 days" }] })) : null,
        h(IconButton, { icon: "paperclip", label: "Attach files" }), h(IconButton, { icon: "template", label: "Insert template (;)" }), h(IconButton, { icon: "bold", label: "Bold" }), h(IconButton, { icon: "link", label: "Link" }),
        h("span", { className: "em-grow" }),
        h("span", { className: "em-subtle", style: { fontSize: 12, marginRight: 6 } }, p.savedLabel || "Draft saved"),
        h(IconButton, { icon: "trash", label: "Discard draft" })));
  }

  function ScreenerCard(props) {
    return h("div", { className: cx("em-screener", props.focused && "is-focused"), style: props.index != null ? { animationDelay: props.index * 40 + "ms" } : null },
      h(Avatar, { name: props.name, size: 40 }),
      h("div", { style: { minWidth: 0 } },
        h("div", { className: "em-row-flex" }, h("span", { style: { fontWeight: 600 } }, props.name), h("span", { className: "em-mono em-subtle", style: { fontSize: 11.5 } }, props.email), props.count > 1 ? h(Badge, null, props.count + " emails") : null),
        h("div", { className: "em-ellipsis", style: { fontSize: 13, marginTop: 4, fontWeight: 550 } }, props.subject),
        h("div", { className: "em-ellipsis em-muted", style: { fontSize: 12.5 } }, props.snippet)),
      h("div", { className: "em-screener-actions" },
        h(Select, { size: "sm", defaultValue: props.category || "people", options: [{ value: "people", label: "Into Inbox", icon: "inbox" }, { value: "feed", label: "Into Feed", icon: "newspaper" }, { value: "records", label: "Into Records", icon: "receipt" }] }),
        h(Button, { variant: "primary", size: "sm", icon: "check", kbd: "Y" }, "Approve"),
        h(Button, { variant: "secondary", size: "sm", icon: "userX", kbd: "N" }, "Block")));
  }

  function CalendarCard(props) {
    var resp = useState(props.response || null);
    return h("div", { className: "em-cal" },
      h("div", { className: "em-cal-date" }, h("div", { className: "em-cal-month" }, props.month || "Dec"), h("div", { className: "em-cal-day" }, props.day || "04"), h("div", { className: "em-cal-wd" }, props.weekday || "Thu")),
      h("div", { className: "em-grow" },
        h("div", { style: { fontWeight: 600 } }, props.title),
        h("div", { className: "em-muted", style: { fontSize: 12.5, marginTop: 2 } }, props.time),
        h("div", { className: "em-subtle", style: { fontSize: 12.5 } }, props.location),
        h("div", { className: "em-row-flex", style: { marginTop: 10 } },
          h(SegmentedControl, { value: resp[0] || "", onChange: function (v) { resp[1](v); }, options: [{ value: "yes", label: "Accept", icon: "check" }, { value: "maybe", label: "Maybe" }, { value: "no", label: "Decline" }] }),
          h(Button, { variant: "ghost", size: "sm", icon: "calendar" }, "Add to calendar"))));
  }

  function FeedItem(props) {
    return h("article", { className: "em-feed-item", style: props.index != null ? { animationDelay: props.index * 50 + "ms" } : null },
      h("div", { className: "em-feed-head" }, h(Avatar, { name: props.sender, size: 26, tone: "newsletter" }), h("span", { style: { fontWeight: 600, fontSize: 13 } }, props.sender),
        h("span", { className: "em-subtle em-mono", style: { fontSize: 11.5, marginLeft: "auto" } }, props.time + " · " + props.readTime)),
      h("div", { className: "em-feed-title" }, props.title),
      h("div", { className: "em-feed-text" }, props.excerpt),
      props.art ? h("div", { className: "em-feed-art", "aria-hidden": true }, h("span", { style: { width: 220, height: 220, left: -40, top: -50 } }), h("span", { style: { width: 140, height: 140, left: 0, top: -10 } }), h("span", { style: { width: 300, height: 300, right: -80, bottom: -200 } })) : null,
      h("div", { className: "em-feed-foot" }, h(Button, { variant: "secondary", size: "sm", iconRight: "arrowRight" }, "Read full issue"),
        h("span", { className: "em-grow" }), h(IconButton, { icon: "bookmark", label: "Set aside", size: "sm" }), h(IconButton, { icon: "x", label: "Unsubscribe", size: "sm" })));
  }

  function TriageBar(props) {
    var a = props.active;
    function b(key, label, icon, kbd, variant) { return h(Button, { key: key, variant: a === key ? "primary" : (variant || "ghost"), icon: icon, kbd: kbd }, label); }
    return h("div", { className: "em-triage", role: "toolbar", "aria-label": "Triage" },
      b("reply", "Reply", "reply", "↵", "secondary"), h("span", { className: "em-vsep" }),
      b("done", "Done", "check", "E"), b("later", "Reply later", "replyLater", "L"), b("snooze", "Snooze", "clock", "H"), b("aside", "Set aside", "bookmark", "A"),
      h("span", { className: "em-vsep" }), h(IconButton, { icon: "chevronUp", label: "Previous (K)" }), h(IconButton, { icon: "chevronDown", label: "Next (J)" }));
  }

  function NoteCard(props) {
    return h("div", { className: "em-note" }, h(Avatar, { name: props.author, size: 26 }),
      h("div", { className: "em-grow" }, h("div", { className: "em-note-meta" }, h(Icon, { name: "lock", size: 12, strokeWidth: 2.25 }), "Internal note · " + props.author + " · " + props.time), props.children));
  }

  /* ---------------- sample data ---------------- */
  var MAIL = [
    { id: 1, from: "Maya Chen", email: "maya@northwind.studio", subject: "Q1 launch plan, final review", snippet: "I've folded in everyone's comments. Two open questions on pricing before we lock it Thursday.", time: "10:42", unread: true, cat: "people", attachments: 2, count: 3, starred: true },
    { id: 2, from: "Daniel Okafor", email: "daniel@okafor.legal", subject: "Re: Contract for the Lisbon office", snippet: "Legal signed off on the revised indemnity clause. Countersigned copy attached.", time: "09:15", unread: true, cat: "people", attachments: 1, count: 4 },
    { id: 3, from: "Priya Raman", email: "priya@halcyon.dev", subject: "Coffee next week?", snippet: "Free Tuesday or Wednesday after 4? There's a new place by the river.", time: "08:51", unread: true, cat: "people" },
    { id: 4, from: "Fieldnotes Weekly", email: "issue@fieldnotes.news", subject: "Issue 112: The quiet power of defaults", snippet: "Most people never change a setting. That makes your defaults the product.", time: "08:30", cat: "newsletter", badges: [{ tone: "newsletter", label: "Newsletter" }] },
    { id: 5, from: "Harbor Air", email: "bookings@harborair.example", subject: "Booking confirmed: BLR → LIS, 14 Jan", snippet: "Confirmation HX7Q2L. Seat 14A. Check-in opens 24 hours before departure.", time: "08:03", cat: "receipt", badges: [{ tone: "receipt", label: "Receipt" }], attachments: 1 },
    { id: 6, from: "Orbit CI", email: "builds@orbit-ci.example", subject: "Build #4821 passed on main", snippet: "All 1,284 checks passed in 6m 12s. Deployed to staging.", time: "07:44", cat: "notification", badges: [{ tone: "neutral", label: "Update" }] },
    { id: 7, from: "Elena Petrova", email: "elena@petrova.design", subject: "Photos from the offsite", snippet: "Uploaded the full set. My favourite is the one on the pier at golden hour.", time: "Yesterday", cat: "people", attachments: 14 },
    { id: 8, from: "Lumen Coffee", email: "orders@lumen.example", subject: "Receipt for order #10442", snippet: "2 × House Blend 250g. Total ₹1,180. Arrives Friday.", time: "Yesterday", cat: "receipt", badges: [{ tone: "receipt", label: "Receipt" }] },
    { id: 9, from: "The Margin", email: "hello@themargin.news", subject: "Why small teams ship faster", snippet: "Fewer handoffs, shorter loops, and one person who says no.", time: "Yesterday", cat: "newsletter", badges: [{ tone: "newsletter", label: "Newsletter" }] },
    { id: 10, from: "Tidewater Bank", email: "alerts@tidewater.example", subject: "Your November statement is ready", snippet: "Sign in to view your statement. We never ask for your password by email.", time: "Mon", cat: "notification", badges: [{ tone: "neutral", label: "Update" }] }
  ];
  function rows(list, opts) {
    opts = opts || {};
    return list.map(function (m, i) {
      return h(MailRow, Object.assign({ key: m.id, index: i }, m, { badges: opts.noBadges ? [] : m.badges, layout: opts.layout, selected: opts.selected === m.id, focused: opts.focused === m.id, showActions: opts.actions === m.id, onClick: opts.onSelect ? function () { opts.onSelect(m.id); } : undefined }));
    });
  }

  function MayaThread(props) {
    return h("div", { className: "em-thread" },
      h("div", { className: "em-thread-head" },
        h("div", { className: "em-row-flex" }, h(Badge, { tone: "accent", dot: true }, "People"), h(Badge, { tone: "outline" }, "me@halcyon.dev"), h(Badge, { tone: "warning", icon: "clock" }, "Follow up Thu")),
        h("h1", { className: "em-h-display" }, "Q1 launch plan, final review")),
      h(MessageCard, { collapsed: true, from: "Daniel Okafor", snippet: "Looks good from my side. One note on the Lisbon timeline…", time: "Mon 16:20" }),
      h(MessageCard, { collapsed: true, from: "Alex Morgan", snippet: "Thanks both. Can we keep the annual discount at 20%?", time: "Mon 17:02" }),
      h(MessageCard, {
        from: "Maya Chen", email: "maya@northwind.studio", time: "10:42", starred: true, trackers: 2,
        body: ["Hi Alex,", "I've folded in everyone's comments from Monday. The plan now has the Lisbon timeline Daniel asked for and the revised onboarding sequence.", "Two open questions before we lock it on Thursday: do we keep the annual discount at 20%, and do we launch the team plan in the same week or hold it for February?", "Design review invite is below. Shout if the time doesn't work.", "Maya"],
        attachments: [{ name: "Q1-launch-plan-v7.pdf", size: "2.4 MB" }, { name: "pricing-model.xlsx", size: "184 KB" }]
      }, h("div", { style: { padding: "0 20px 16px 60px" } }, h(CalendarCard, { title: "Design review: Q1 launch", time: "Thursday, 4 December · 15:00–16:00", location: "Video call · link in invite", day: "04", weekday: "Thu" }))),
      props.reply === false ? null : h("div", { className: "em-msg", style: { display: "flex", alignItems: "center", gap: 12, padding: "12px 14px 12px 16px", cursor: "text", boxShadow: "var(--shadow-key)" } },
        h(Avatar, { name: "Alex Morgan", size: 28 }), h("span", { className: "em-subtle em-grow", style: { fontSize: 13 } }, "Reply to Maya…"),
        h(Kbd, null, "R"), h(Button, { size: "sm", variant: "ghost", icon: "replyAll" }, "Reply all")));
  }

  function ReaderToolbar() {
    return h("div", { className: "em-toolbar" },
      h(IconButton, { icon: "check", label: "Done (E)" }), h(IconButton, { icon: "replyLater", label: "Reply later (L)" }), h(IconButton, { icon: "clock", label: "Snooze (H)" }), h(IconButton, { icon: "bookmark", label: "Set aside (A)" }),
      h("span", { className: "em-vsep" }), h(IconButton, { icon: "tag", label: "Label" }), h(IconButton, { icon: "trash", label: "Trash (#)" }), h(IconButton, { icon: "more", label: "More" }),
      h("span", { className: "em-grow" }), h("span", { className: "em-subtle em-mono", style: { fontSize: 11.5, marginRight: 8 } }, "1 of 12"),
      h(IconButton, { icon: "chevronUp", label: "Previous (K)" }), h(IconButton, { icon: "chevronDown", label: "Next (J)" }));
  }

  function ListHead(props) {
    return h(PaneHeader, { title: props.title || "Inbox", subtitle: props.subtitle || "All inboxes · 12 unread", border: props.border },
      props.children || [h(IconButton, { key: "f", icon: "filter", label: "Filter" }), h(IconButton, { key: "r", icon: "refresh", label: "Refresh" })]);
  }

  /* ---------------- screens ---------------- */
  var S = {};

  S.Classic = function () {
    var sel = useState(1); var foc = useState(1);
    useEffect(function () {
      function onKey(e) {
        var ids = MAIL.map(function (m) { return m.id; }); var i = ids.indexOf(foc[0]);
        if (e.key === "j" && i < ids.length - 1) { foc[1](ids[i + 1]); sel[1](ids[i + 1]); }
        if (e.key === "k" && i > 0) { foc[1](ids[i - 1]); sel[1](ids[i - 1]); }
      }
      window.addEventListener("keydown", onKey); return function () { window.removeEventListener("keydown", onKey); };
    });
    return h(AppShell, { active: "inbox", echo: { mode: "Inbox", message: "Tip: you can press E instead of clicking Done" } },
      h("div", { className: "em-pane em-pane-list" }, h(ListHead, null),
        h("div", { className: "em-pane-body" }, h("div", { className: "em-list" }, rows(MAIL, { selected: sel[0], focused: foc[0], onSelect: function (id) { sel[1](id); foc[1](id); } })))),
      h("div", { className: "em-pane em-pane-fill" }, h(ReaderToolbar), h("div", { className: "em-pane-body" }, h(MayaThread))));

  };

  S.Tabs = function () {
    var t = useState("primary");
    var map = { primary: MAIL.filter(function (m) { return m.cat === "people"; }), updates: MAIL.filter(function (m) { return m.cat === "notification"; }), newsletters: MAIL.filter(function (m) { return m.cat === "newsletter"; }), receipts: MAIL.filter(function (m) { return m.cat === "receipt"; }) };
    return h(AppShell, { active: "inbox" },
      h("div", { className: "em-pane em-pane-fill" },
        h(ListHead, { subtitle: "Tabs view · grouped by category" }, h(SegmentedControl, { defaultValue: "all", options: [{ value: "all", label: "All" }, { value: "unread", label: "Unread" }, { value: "starred", label: "Starred" }] }), h(IconButton, { icon: "filter", label: "Filter" })),
        h(Tabs, { value: t[0], onChange: t[1], items: [
          { value: "primary", label: "Primary", icon: "inbox", count: 3 }, { value: "updates", label: "Updates", icon: "bell", count: 2, tone: "ink-muted" },
          { value: "newsletters", label: "Newsletters", icon: "newspaper", count: 12, tone: "newsletter" }, { value: "receipts", label: "Receipts", icon: "receipt", count: 4, tone: "receipt" }] }),
        h("div", { className: "em-pane-body" }, h("div", { className: "em-list", key: t[0] }, rows(map[t[0]].concat(t[0] === "primary" ? [MAIL[1], MAIL[0], MAIL[6]].map(function (m) { return Object.assign({}, m, { id: m.id + 100, unread: false, time: "Fri" }); }) : []), { layout: "line", focused: map[t[0]][0] && map[t[0]][0].id, noBadges: true, actions: map[t[0]][1] && map[t[0]][1].id })))));
  };

  S.Streams = function () {
    var t = useState("feed");
    var feed = [
      { sender: "Fieldnotes Weekly", time: "08:30", readTime: "6 min read", title: "Issue 112: The quiet power of defaults", excerpt: "Most people never open settings. Whatever ships switched on is, for nearly everyone, the product. This week: how three teams picked their defaults, and the one they regret.", art: true },
      { sender: "The Margin", time: "Yesterday", readTime: "4 min read", title: "Why small teams ship faster", excerpt: "Fewer handoffs, shorter feedback loops, and one person whose job is to say no. We looked at forty launches to see what actually sped teams up." },
      { sender: "Low Tide", time: "Sun", readTime: "9 min read", title: "Notes from a year of writing every morning", excerpt: "The routine survived three moves and a newborn. Here's what stuck and what quietly fell away." }
    ];
    return h(AppShell, { active: "inbox" },
      h("div", { className: "em-pane em-pane-fill" },
        h(Pills, { value: t[0], onChange: t[1], items: [{ value: "inbox", label: "Inbox", icon: "inbox", count: 3 }, { value: "feed", label: "Feed", icon: "newspaper", count: 12 }, { value: "records", label: "Records", icon: "receipt", count: 4 }], right: [h(Button, { key: "m", variant: "ghost", size: "sm", icon: "check" }, "Mark all read"), h(IconButton, { key: "s", icon: "settings", label: "Stream settings", size: "sm" })] }),
        h("hr", { className: "em-sep" }),
        h("div", { className: "em-pane-body", style: { background: "var(--well)" } },
          t[0] === "feed" ? h("div", { style: { maxWidth: 680, margin: "0 auto", padding: "24px 0 40px", display: "flex", flexDirection: "column", gap: 16 } },
            h("div", { className: "em-row-flex" }, h("h2", { className: "em-h-title" }, "Feed"), h("span", { className: "em-subtle", style: { fontSize: 12.5 } }, "12 new from 6 newsletters · scroll to mark read")),
            feed.map(function (f, i) { return h(FeedItem, Object.assign({ key: i, index: i }, f)); }))
            : h("div", { style: { maxWidth: 880, margin: "0 auto", padding: 16 } }, h(Card, { flush: true }, h("div", { className: "em-list" }, rows(t[0] === "inbox" ? MAIL.filter(function (m) { return m.cat === "people"; }) : MAIL.filter(function (m) { return m.cat === "receipt" || m.cat === "notification"; }), { layout: "line" })))))));
  };

  S.Split = function () {
    var t = useState("important");
    var important = [MAIL[0], MAIL[1], MAIL[2], MAIL[6]];
    var other = [MAIL[3], MAIL[4], MAIL[5], MAIL[7], MAIL[8], MAIL[9]];
    return h(AppShell, { active: "inbox", echo: { mode: "Split", message: "Archived “Coffee next week?”", undo: true, keys: [[["Tab"], "next split"], [["E"], "done"]] } },
      h("div", { className: "em-pane em-pane-fill" },
        h(Pills, { value: t[0], onChange: t[1], items: [{ value: "important", label: "Important", count: 4 }, { value: "other", label: "Other", count: 14 }, { value: "team", label: "Team", count: 3 }, { value: "support", label: "support@", count: 4 }, { value: "shopping", label: "Shopping aliases", count: 6 }],
          right: [h("span", { key: "k", className: "em-subtle", style: { fontSize: 12, display: "inline-flex", gap: 6, alignItems: "center" } }, h(Kbd, null, "Tab"), "next split"), h(IconButton, { key: "p", icon: "plus", label: "New split", size: "sm" })] }),
        h("hr", { className: "em-sep" }),
        h("div", { className: "em-pane-body" }, h("div", { className: "em-list", key: t[0] }, rows(t[0] === "important" ? important : other, { layout: "line", focused: (t[0] === "important" ? important : other)[0].id, actions: (t[0] === "important" ? important : other)[0].id })))));

  };

  S.Sections = function () {
    return h(AppShell, { active: "inbox" },
      h("div", { className: "em-pane em-pane-list", style: { width: 440 } }, h(ListHead, { subtitle: "Sections view" }),
        h("div", { className: "em-pane-body" }, h("div", { className: "em-list" },
          h(SectionHeader, { label: "Pinned", icon: "pin", count: 1 }), rows([MAIL[0]], { selected: 1 }),
          h(SectionHeader, { label: "People", icon: "users", tone: "accent", count: 3 }), rows([MAIL[1], MAIL[2], MAIL[6]]),
          h(SectionHeader, { label: "Notifications", icon: "bell", count: 2, collapsed: true, summary: "Orbit CI, Tidewater Bank" }),
          h(SectionHeader, { label: "Newsletters", icon: "newspaper", tone: "newsletter", count: 2, action: "Archive all" }), rows([MAIL[3], MAIL[8]], { noBadges: true }),
          h(SectionHeader, { label: "Receipts", icon: "receipt", tone: "receipt", count: 2, collapsed: true, summary: "Harbor Air, Lumen Coffee" })))),
      h("div", { className: "em-pane em-pane-fill" }, h(ReaderToolbar), h("div", { className: "em-pane-body" }, h(MayaThread, { reply: false }))));
  };

  S.Focus = function () {
    var a = useState("done");
    return h(AppShell, { sidebar: false },
      h("div", { className: "em-pane em-pane-fill", style: { background: "var(--well)" } },
        h("div", { className: "em-pane-head" },
          h(Button, { variant: "ghost", size: "sm", icon: "x", kbd: "Esc" }, "Exit focus"),
          h("div", { className: "em-grow", style: { display: "flex", justifyContent: "center", alignItems: "center", gap: 12 } },
            h("span", { className: "em-mono em-subtle", style: { fontSize: 12 } }, "3 of 14"), h(Progress, { value: 21, size: "sm", style: { width: 220 } })),
          h(SegmentedControl, { defaultValue: "inbox", options: [{ value: "inbox", label: "Inbox" }, { value: "later", label: "Reply later" }] })),
        h("div", { className: "em-pane-body" }, h("div", { style: { maxWidth: 760, margin: "8px auto 0", padding: "0 0 120px" } },
          h("h1", { className: "em-h-display", style: { margin: "8px 0 16px" } }, "Re: Contract for the Lisbon office"),
          h(MessageCard, { from: "Daniel Okafor", email: "daniel@okafor.legal", time: "09:15", style: { boxShadow: "var(--shadow-card)" },
            body: ["Alex,", "Legal signed off on the revised indemnity clause this morning. I've attached the countersigned copy and a redline against v3 so you can see exactly what moved.", "The only open item is the start date. The landlord can do 1 February or 15 February. Can you confirm by Friday so I can send the final?", "Best,", "Daniel"],
            attachments: [{ name: "Lisbon-lease-countersigned.pdf", size: "1.1 MB" }, { name: "redline-v3-v4.pdf", size: "640 KB" }] }))),
        h("div", { style: { position: "absolute", left: 0, right: 0, bottom: 24, display: "flex", justifyContent: "center" } }, h(TriageBar, { active: a[0] }))));
  };

  S.Thread = function () {
    return h(AppShell, { active: "inbox" },
      h("div", { className: "em-pane em-pane-fill" }, h(ReaderToolbar), h("div", { className: "em-pane-body" }, h(MayaThread))),
      h("aside", { className: "em-pane", style: { width: 300, flex: "none", borderLeft: "1px solid var(--line)" } },
        h("div", { className: "em-pane-body", style: { padding: 20, display: "flex", flexDirection: "column", gap: 18 } },
          h("div", { style: { display: "flex", flexDirection: "column", alignItems: "center", gap: 8, textAlign: "center", paddingTop: 8 } },
            h(Avatar, { name: "Maya Chen", size: 56 }), h("div", { style: { fontWeight: 650, fontSize: 15 } }, "Maya Chen"), h("div", { className: "em-mono em-subtle", style: { fontSize: 11.5 } }, "maya@northwind.studio"),
            h("div", { className: "em-row-flex" }, h(Button, { size: "sm", icon: "compose" }, "Email"), h(Button, { size: "sm", icon: "star" }, "VIP"))),
          h("hr", { className: "em-sep" }),
          h("dl", { className: "em-kv" }, h("dt", null, "Company"), h("dd", null, "Northwind Studio"), h("dt", null, "First email"), h("dd", null, "March 2024"), h("dt", null, "Threads"), h("dd", { className: "em-mono" }, "48"), h("dt", null, "You reply in"), h("dd", null, "about 2 hours")),
          h("div", null, h("div", { className: "em-label-caps", style: { marginBottom: 8 } }, "Recent"),
            ["Brand refresh kickoff", "Invoice NW-2291", "Offsite agenda draft"].map(function (s, i) { return h("div", { key: i, className: "em-side-item", style: { height: 30, fontSize: 12.5 } }, h(Icon, { name: "mail", size: 14 }), h("span", { className: "em-ellipsis" }, s)); })),
          h("div", null, h("div", { className: "em-label-caps", style: { marginBottom: 8 } }, "Shared files"),
            h("div", { style: { display: "flex", flexDirection: "column", gap: 6 } }, h(AttachmentChip, { name: "brand-guidelines.pdf", size: "8.2 MB" }), h(AttachmentChip, { name: "offsite-photos.zip", size: "212 MB" }))))));
  };

  S.Compose = function () {
    return h(AppShell, { active: "inbox" },
      h("div", { className: "em-pane em-pane-list" }, h(ListHead, null), h("div", { className: "em-pane-body" }, h("div", { className: "em-list" }, rows(MAIL, { selected: 1 })))),
      h("div", { className: "em-pane em-pane-fill" }, h(ReaderToolbar), h("div", { className: "em-pane-body" }, h(MayaThread, { reply: false }))),
      h("div", { style: { position: "absolute", right: 20, bottom: 0, zIndex: 10 } },
        h(Composer, { title: "Re: Q1 launch plan, final review", to: ["Maya Chen", "Daniel Okafor"], subject: "Re: Q1 launch plan, final review", sendMenuOpen: true, savedLabel: "Saved 2s ago",
          body: ["Hi Maya,", "Let's keep the annual discount at 20% and hold the team plan for February. That gives support a clean week after launch.", "Thursday at 15:00 works."] })));
  };

  S.CommandPalette = function () {
    return h(AppShell, { active: "inbox", overlay: h(CommandPalette, { query: "", groups: [
      { label: "Suggested", items: [{ icon: "compose", label: "Compose new message", kbd: ["C"], active: true }, { icon: "check", label: "Mark done", hint: "Q1 launch plan, final review", kbd: ["E"] }, { icon: "clock", label: "Snooze until…", kbd: ["H"] }, { icon: "mask", label: "Create alias and copy", kbd: ["Ctrl", "Shift", "A"] }] },
      { label: "Go to", items: [{ icon: "inbox", label: "Inbox", kbd: ["G", "then", "I"] }, { icon: "userCheck", label: "Screener", hint: "5 waiting", kbd: ["G", "then", "S"] }, { icon: "mask", label: "Aliases", kbd: ["G", "then", "A"] }] },
      { label: "Switch view", items: [{ icon: "layers", label: "Classic", hint: "current" }, { icon: "hash", label: "Tabs" }, { icon: "newspaper", label: "Streams" }] },
      { label: "People", items: [{ avatar: "Maya Chen", label: "Maya Chen", hint: "maya@northwind.studio" }] }] }) },
      h("div", { className: "em-pane em-pane-list" }, h(ListHead, null), h("div", { className: "em-pane-body" }, h("div", { className: "em-list" }, rows(MAIL, { selected: 1 })))),
      h("div", { className: "em-pane em-pane-fill" }, h(ReaderToolbar), h("div", { className: "em-pane-body" }, h(MayaThread))));
  };

  S.Search = function () {
    function hl(text, word) {
      var i = text.toLowerCase().indexOf(word);
      if (i < 0) return text;
      return [text.slice(0, i), h("mark", { key: "m", className: "em-mark" }, text.slice(i, i + word.length)), text.slice(i + word.length)];
    }
    var res = [
      { id: 1, from: "Maya Chen", subject: hl("Q1 launch plan, final review", "launch"), snippet: hl("Two open questions on pricing before we lock the launch on Thursday.", "launch"), time: "10:42", unread: true, attachments: 2 },
      { id: 2, from: "Maya Chen", subject: hl("Launch checklist v3", "launch"), snippet: "Moved QA to Monday and added the press embargo time.", time: "Nov 21", attachments: 1 },
      { id: 3, from: "Maya Chen", subject: "Pricing page copy", snippet: hl("Draft for the launch week. Shorter hero, fewer plans.", "launch"), time: "Nov 14", attachments: 3 },
      { id: 4, from: "Maya Chen", subject: hl("Soft launch metrics", "launch"), snippet: "Week one numbers attached. Activation is up 9 points.", time: "Oct 30", attachments: 1 }
    ];
    return h(AppShell, { active: "inbox" },
      h("div", { className: "em-pane em-pane-fill" },
        h("div", { style: { padding: "14px 18px 10px", display: "flex", flexDirection: "column", gap: 10, borderBottom: "1px solid var(--line)" } },
          h(Input, { icon: "search", defaultValue: "launch from:maya has:attachment", focused: true, kbd: ["Esc"], "aria-label": "Search" }),
          h("div", { className: "em-row-flex", style: { flexWrap: "wrap" } },
            h(RecipientChip, { name: "From: Maya Chen" }), h("span", { className: "em-chip", style: { paddingLeft: 8 } }, h(Icon, { name: "paperclip", size: 13 }), "Has attachment", h("span", { className: "em-chip-x" }, h(Icon, { name: "x", size: 12 }))),
            h(Select, { size: "sm", defaultValue: "any", options: [{ value: "any", label: "Any time" }, { value: "30", label: "Last 30 days" }, { value: "y", label: "This year" }] }),
            h(Select, { size: "sm", defaultValue: "all", options: [{ value: "all", label: "All inboxes" }, { value: "me", label: "me@halcyon.dev" }] }),
            h("span", { className: "em-grow" }), h("span", { className: "em-subtle em-mono", style: { fontSize: 11.5 } }, "4 results · 12 ms"))),
        h("div", { className: "em-pane-body" }, h("div", { className: "em-list", style: { maxWidth: 900 } }, res.map(function (m, i) { return h(MailRow, Object.assign({ key: m.id, index: i, focused: i === 0 }, m)); })))));
  };

  S.Screener = function () {
    var q = [
      { name: "Jonah Reyes", email: "jonah@reyes.studio", subject: "Intro: Jonah from Reyes Studio", snippet: "Saw your talk on keyboard-first tools and wanted to say hi. We're building…", count: 1 },
      { name: "Clearpath Insurance", email: "offers@clearpath.example", subject: "Your quote is waiting", snippet: "Finish your application in two minutes and save up to 30%.", count: 3, category: "records" },
      { name: "Ana Souza", email: "ana.souza@uni.example", subject: "Research interview request", snippet: "I'm studying how small teams handle shared inboxes. Would you have 20 minutes?", count: 1 },
      { name: "Kiln & Co", email: "news@kiln.example", subject: "New glazes are in", snippet: "Our winter collection just landed. Members get early access this week.", count: 2, category: "feed" },
      { name: "Noah Kim", email: "noah@halcyon-partners.example", subject: "Re: Partnership", snippet: "Following up on my last note. Are you the right person for this?", count: 2 }
    ];
    return h(AppShell, { active: "screener" },
      h("div", { className: "em-pane em-pane-fill" },
        h(PaneHeader, { title: "Screener", subtitle: "5 first-time senders waiting", border: true }, h(Button, { variant: "ghost", size: "sm", icon: "settings" }, "Screener settings")),
        h("div", { className: "em-pane-body" }, h("div", { style: { maxWidth: 860, margin: "0 auto", padding: 24, display: "flex", flexDirection: "column", gap: 10 } },
          h(Banner, { tone: "info", title: "New senders wait here until you decide.", action: h(Button, { variant: "ghost", size: "sm" }, "Turn off") }, "Approve once and their mail goes straight through. Block and you never hear from them again. People you've emailed first skip the Screener."),
          q.map(function (s, i) { return h(ScreenerCard, Object.assign({ key: i, index: i, focused: i === 0 }, s)); })))));
  };

  S.InboxZero = function () {
    return h(AppShell, { active: "inbox" },
      h("div", { className: "em-pane em-pane-fill" }, h(ListHead, { subtitle: "All inboxes" }),
        h("div", { className: "em-pane-body", style: { display: "grid", placeItems: "center" } },
          h(EmptyState, { rings: true, title: "You're all caught up", text: "3 threads waiting in Reply later. 2 snoozed threads come back at 16:00.", action: [h(Button, { key: "a", variant: "primary", icon: "replyLater", kbd: ["G", "L"] }, "Clear Reply later"), h(Button, { key: "b", icon: "newspaper" }, "Open Feed")] }))));
  };

  S.Aliases = function () {
    var data = [
      { a: "quiet.fox.82", label: "Netflix", dest: "me@halcyon.dev", recv: 41, last: "2h ago", on: true },
      { a: "amber.kite.17", label: "Harbor Air", dest: "me@halcyon.dev", recv: 12, last: "Today", on: true },
      { a: "shop-lumen", label: "Lumen Coffee", dest: "Gmail · alex.m@…", recv: 8, last: "Yesterday", on: true, ext: true },
      { a: "late.river.04", label: "Conference 2025", dest: "me@halcyon.dev", recv: 206, last: "3m ago", on: true, leak: true },
      { a: "news-fieldnotes", label: "Fieldnotes Weekly", dest: "Feed", recv: 52, last: "08:30", on: true },
      { a: "spare.moss.55", label: "Old forum", dest: "me@halcyon.dev", recv: 0, last: "Mar", on: false }
    ];
    return h(AppShell, { active: "aliases" },
      h("div", { className: "em-pane em-pane-fill" },
        h(PaneHeader, { title: "Aliases", subtitle: "relay.halcyon.dev · your real address stays private", border: true },
          h(Input, { icon: "search", placeholder: "Find alias", size: "sm", style: { width: 200 } }), h(Button, { variant: "primary", size: "sm", icon: "plus", kbd: ["Ctrl", "Shift", "A"] }, "New alias")),
        h("div", { className: "em-pane-body" }, h("div", { style: { padding: 20, display: "flex", flexDirection: "column", gap: 14 } },
          h("div", { style: { display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 12 } },
            h(StatTile, { label: "Active aliases", value: "21", icon: "mask" }), h(StatTile, { label: "Turned off", value: "2", icon: "x" }),
            h(StatTile, { label: "Blocked this month", value: "148", icon: "shieldCheck", delta: "+32 vs last month", trend: "up" }), h(StatTile, { label: "Possible leaks", value: "1", icon: "alert", delta: "late.river.04" })),
          h(Banner, { tone: "warning", title: "late.river.04 may have leaked.", action: h(Button, { size: "sm" }, "Turn off alias") }, "It was made for Conference 2025, but 38 messages this week came from 11 unrelated senders."),
          h(Card, { flush: true }, h(Table, { columns: [
            { key: "a", label: "Alias", render: function (r) { return h("div", null, h("div", { className: "em-mono", style: { fontSize: 12.5, fontWeight: 550 } }, r.a + "@relay.halcyon.dev"), h("div", { className: "em-subtle", style: { fontSize: 12 } }, r.label)); } },
            { key: "dest", label: "Delivers to", render: function (r) { return h(Badge, { tone: r.ext ? "alias" : r.dest === "Feed" ? "newsletter" : "outline", icon: r.ext ? "external" : r.dest === "Feed" ? "newspaper" : "inbox" }, r.dest); } },
            { key: "recv", label: "Received", align: "right", num: true },
            { key: "last", label: "Last email", muted: true },
            { key: "st", label: "Status", render: function (r) { return r.leak ? h(Badge, { tone: "warning", icon: "alert" }, "Check") : r.on ? h(Badge, { tone: "success", dot: true }, "Active") : h(Badge, { dot: true }, "Off"); } },
            { key: "on", label: "", width: 90, align: "right", render: function (r) { return h("div", { className: "em-row-flex", style: { justifyContent: "flex-end" } }, h(Switch, { defaultChecked: r.on, ariaLabel: "Alias on" }), h(IconButton, { icon: "copy", label: "Copy alias", size: "sm" })); } }
          ], rows: data }))))));
  };

  S.Domains = function () {
    var recs = [
      { t: "MX", n: "relay", v: "feedback-smtp.eu-west-1.amazonses.com", p: "10", s: "verified" },
      { t: "TXT", n: "send.relay", v: "v=spf1 include:amazonses.com ~all", p: "", s: "verified" },
      { t: "TXT", n: "resend._domainkey.relay", v: "p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQC8…", p: "", s: "pending" },
      { t: "MX", n: "relay", v: "inbound-smtp.eu-west-1.amazonaws.com", p: "10", s: "failed" }
    ];
    var tone = { verified: "success", pending: "warning", failed: "danger" };
    return h(AppShell, { active: "domains" },
      h("div", { className: "em-pane em-pane-fill" },
        h(PaneHeader, { title: "Domains", subtitle: "Addresses unlock once a domain is verified", border: true }, h(Button, { variant: "primary", size: "sm", icon: "plus" }, "Add domain")),
        h("div", { className: "em-pane-body" }, h("div", { style: { padding: 20, display: "flex", flexDirection: "column", gap: 14, maxWidth: 1000 } },
          h(Card, { icon: "globe", title: "halcyon.dev", description: "Sending and receiving · eu-west-1 · 3 addresses", actions: h(Badge, { tone: "success", icon: "check" }, "Verified") }),
          h(Card, { icon: "globe", title: "relay.halcyon.dev", description: "Alias subdomain · catch-all on", actions: h("div", { className: "em-row-flex" }, h(Badge, { tone: "warning", icon: "clock" }, "Under verification"), h(Button, { size: "sm", icon: "refresh" }, "Verify now")) },
            h("div", { style: { display: "flex", flexDirection: "column", gap: 14 } },
              h(Steps, { current: 2, steps: ["Add domain", "Add DNS records", "Verify", "Ready"] }),
              h(Banner, { tone: "danger", title: "One MX record doesn't match." }, "Your registrar shows priority 20. Change it to 10, then verify again. DNS changes can take up to an hour."),
              h("div", { style: { border: "1px solid var(--line)", borderRadius: "var(--radius-md)", overflow: "hidden" } },
                h(Table, { columns: [
                  { key: "t", label: "Type", width: 70, render: function (r) { return h(Badge, { tone: "outline" }, r.t); } },
                  { key: "n", label: "Name", render: function (r) { return h("span", { className: "em-mono", style: { fontSize: 12 } }, r.n); } },
                  { key: "v", label: "Value", render: function (r) { return h("div", { className: "em-row-flex", style: { maxWidth: 360 } }, h("span", { className: "em-mono em-ellipsis", style: { fontSize: 12 } }, r.v), h(IconButton, { icon: "copy", label: "Copy value", size: "xs" })); } },
                  { key: "p", label: "Priority", num: true },
                  { key: "s", label: "Status", render: function (r) { return h(Badge, { tone: tone[r.s], dot: true }, r.s === "verified" ? "Verified" : r.s === "pending" ? "Pending" : "Failed"); } }
                ], rows: recs }))))))));
  };

  S.Settings = function () {
    var view = useState("classic");
    var views = [
      { v: "classic", label: "Classic", d: "One list with a reading pane", thumb: [["a", 26, 70], ["", 0, 0]] },
      { v: "tabs", label: "Tabs", d: "Category tabs across the top" },
      { v: "streams", label: "Streams", d: "Inbox, Feed and Records apart" },
      { v: "split", label: "Split", d: "Splits you cycle with Tab" },
      { v: "sections", label: "Sections", d: "One list in collapsible groups" }
    ];
    function thumb(v) {
      var bar = function (w, c, hgt) { return h("i", { style: { width: w, height: hgt || 6 }, className: c || "" }); };
      var col = function (children, style) { return h.apply(null, ["div", { style: Object.assign({ display: "flex", flexDirection: "column", gap: 4 }, style) }].concat(children)); };
      if (v === "classic") return h("div", { className: "em-viewthumb" }, col([bar(46, "a"), bar(40), bar(46), bar(36), bar(42)], { width: 48 }), col([bar(70, "", 8), bar(80), bar(64), bar(74)], { flex: 1, borderLeft: "1px solid var(--line)", paddingLeft: 6 }));
      if (v === "tabs") return h("div", { className: "em-viewthumb", style: { flexDirection: "column" } }, h("div", { style: { display: "flex", gap: 4 } }, bar(20, "a"), bar(20), bar(20, "n"), bar(20, "r")), bar("100%"), bar("90%"), bar("95%"), bar("80%"));
      if (v === "streams") return h("div", { className: "em-viewthumb", style: { justifyContent: "center" } }, col([bar(60, "n", 22), bar(60, "n", 22), bar(60, "n", 10)], { width: 70 }));
      if (v === "split") return h("div", { className: "em-viewthumb", style: { flexDirection: "column" } }, h("div", { style: { display: "flex", gap: 4 } }, bar(26, "a", 8), bar(18, "", 8), bar(18, "", 8)), bar("100%"), bar("92%"), bar("96%"), bar("85%"));
      return h("div", { className: "em-viewthumb", style: { flexDirection: "column" } }, bar(34, "a"), bar("90%"), bar("80%"), bar(40, "n"), bar("85%"), bar(30, "r"));
    }
    var nav = ["General", "Appearance & views", "Shortcuts", "Notifications", "Privacy", "Resend account", "Security"];
    return h(AppShell, { active: "settings" },
      h("div", { className: "em-pane", style: { width: 220, flex: "none", borderRight: "1px solid var(--line)", padding: "14px 10px" } },
        h("div", { className: "em-pane-title", style: { padding: "4px 10px 12px" } }, "Settings"),
        nav.map(function (n, i) { return h(SidebarItem, { key: n, label: n, icon: ["settings", "sun", "keyboard", "bell", "shield", "key", "lock"][i], active: i === 1 }); })),
      h("div", { className: "em-pane em-pane-fill" }, h("div", { className: "em-pane-body" }, h("div", { style: { maxWidth: 760, padding: "28px 32px 40px", display: "flex", flexDirection: "column", gap: 26 } },
        h("div", null, h("h2", { className: "em-h-title" }, "Appearance & views"), h("div", { className: "em-muted", style: { fontSize: 13, marginTop: 2 } }, "Changes apply instantly on this device.")),
        h("div", { style: { display: "grid", gridTemplateColumns: "180px 1fr", gap: "18px 24px", alignItems: "center" } },
          h("div", { className: "em-field-label" }, "Theme"), h("div", null, h(SegmentedControl, { defaultValue: "system", options: [{ value: "light", label: "Light", icon: "sun" }, { value: "dark", label: "Dark", icon: "moon" }, { value: "system", label: "System", icon: "monitor" }] })),
          h("div", { className: "em-field-label" }, "Density"), h("div", null, h(SegmentedControl, { defaultValue: "comfortable", options: [{ value: "compact", label: "Compact" }, { value: "comfortable", label: "Comfortable" }, { value: "roomy", label: "Roomy" }] })),
          h("div", { className: "em-field-label" }, "Reading pane"), h("div", null, h(Select, { defaultValue: "right", options: [{ value: "right", label: "Right of the list" }, { value: "below", label: "Below the list" }, { value: "off", label: "Off (open full window)" }], style: { width: 240 } }))),
        h("div", null,
          h("div", { className: "em-field-label", style: { marginBottom: 4 } }, "Inbox view"), h("div", { className: "em-field-hint", style: { marginBottom: 12 } }, "Switch anytime with Ctrl K → Switch view. Focus mode works on top of every view."),
          h("div", { style: { display: "grid", gridTemplateColumns: "repeat(5, 1fr)", gap: 10 } }, views.map(function (v) {
            return h("div", { key: v.v, className: cx("em-viewcard", view[0] === v.v && "is-active"), onClick: function () { view[1](v.v); }, role: "radio", "aria-checked": view[0] === v.v, tabIndex: 0 },
              thumb(v.v), h("div", null, h("div", { style: { fontSize: 13, fontWeight: 600 } }, v.label), h("div", { className: "em-subtle", style: { fontSize: 11.5, lineHeight: "15px" } }, v.d)));
          }))),
        h("hr", { className: "em-sep" }),
        h("div", { style: { display: "flex", flexDirection: "column", gap: 18 } },
          h("div", { className: "em-label-caps" }, "Optional features"),
          h(Switch, { label: "Screener", description: "First-time senders wait for your approval before reaching the inbox.", defaultChecked: true }),
          h(Switch, { label: "Catch-all on relay.halcyon.dev", description: "Accept mail to any address on the alias subdomain and turn it into an alias automatically." , defaultChecked: true }),
          h(Switch, { label: "Load remote images", description: "Off keeps trackers out. You can still load images per message or per sender." }),
          h(Switch, { label: "Shortcut hints", description: "Show the keyboard shortcut when you use the mouse for an action.", defaultChecked: true }),
          h("div", { className: "em-switch-wrap", style: { cursor: "default" } }, h("div", { className: "em-switch-text" }, h("div", { className: "em-switch-label" }, "Undo send window"), h("div", { className: "em-switch-desc" }, "How long a sent message waits before it leaves.")),
            h(Select, { size: "sm", defaultValue: "10", options: [{ value: "5", label: "5 seconds" }, { value: "10", label: "10 seconds" }, { value: "20", label: "20 seconds" }, { value: "30", label: "30 seconds" }] })))))));
  };

  S.SharedInbox = function () {
    var items = [
      { id: 21, from: "Sam Whitfield", subject: "Can't reset my password", snippet: "The reset link says it expired the moment I click it.", time: "11:02", unread: true, badges: [{ tone: "warning", label: "Open" }] },
      { id: 22, from: "Rita Gomez", subject: "Invoice shows the wrong VAT", snippet: "Our company is in Portugal, the invoice says 0%.", time: "10:18", unread: true, badges: [{ tone: "accent", label: "Priya" }] },
      { id: 23, from: "Tom Becker", subject: "Feature request: export to CSV", snippet: "Would love to pull reports into our BI tool.", time: "09:40", badges: [{ tone: "neutral", label: "Pending" }] },
      { id: 24, from: "Lina Haddad", subject: "Thanks for the quick fix!", snippet: "Works perfectly now, appreciate it.", time: "Yesterday", badges: [{ tone: "success", label: "Done" }] }
    ];
    return h(AppShell, { active: "support" },
      h("div", { className: "em-pane em-pane-list" },
        h(PaneHeader, { title: "support@halcyon.dev", subtitle: "Shared with 3 people" }, h(AvatarStack, { names: ["Priya Raman", "Leo Brandt", "Alex Morgan"], size: 24 })),
        h(Pills, { defaultValue: "open", items: [{ value: "open", label: "Open", count: 2 }, { value: "mine", label: "Mine", count: 1 }, { value: "pending", label: "Pending", count: 1 }, { value: "done", label: "Done" }] }),
        h("div", { className: "em-pane-body" }, h("div", { className: "em-list" }, items.map(function (m, i) { return h(MailRow, Object.assign({ key: m.id, index: i, selected: i === 0 }, m)); })))),
      h("div", { className: "em-pane em-pane-fill" },
        h("div", { className: "em-toolbar" },
          h(Select, { size: "sm", defaultValue: "alex", options: [{ value: "none", label: "Unassigned", icon: "users" }, { value: "alex", label: "Alex Morgan", avatar: "Alex Morgan" }, { value: "priya", label: "Priya Raman", avatar: "Priya Raman" }, { value: "leo", label: "Leo Brandt", avatar: "Leo Brandt" }], prefix: "Assignee" }),
          h(SegmentedControl, { defaultValue: "open", options: [{ value: "open", label: "Open" }, { value: "pending", label: "Pending" }, { value: "done", label: "Done" }] }),
          h("span", { className: "em-grow" }), h(IconButton, { icon: "tag", label: "Label" }), h(IconButton, { icon: "more", label: "More" })),
        h("div", { className: "em-pane-body" }, h("div", { className: "em-thread" },
          h("h1", { className: "em-h-display" }, "Can't reset my password"),
          h(MessageCard, { from: "Sam Whitfield", email: "sam.whitfield@example.com", to: "support@halcyon.dev", time: "11:02", body: ["Hi there,", "Every time I click the reset link it says it has expired, even when I open it straight away. I've tried three times in the last hour.", "Sam"] }),
          h(NoteCard, { author: "Priya Raman", time: "11:10" }, "Probably the link scanner in their mail gateway opening it first. Can you send the code-based reset instead?"),
          h("div", { className: "em-presence" }, h(Avatar, { name: "Leo Brandt", size: 22, online: true }), h("span", null, h("b", { style: { color: "var(--ink)" } }, "Leo"), " is viewing this thread"), h("span", { className: "em-typing", "aria-hidden": true }, h("i"), h("i"), h("i"))),
          h(Composer, { inline: true, to: ["Sam Whitfield"], subject: "Re: Can't reset my password", from: "support", body: ["Hi Sam,", "Sorry about that. Some mail filters open links before you do, which uses them up. I've sent you a 6-digit code instead that works for 15 minutes."] })))));
  };

  S.Import = function () {
    return h(AppShell, { active: "import" },
      h("div", { className: "em-pane em-pane-fill" },
        h(PaneHeader, { title: "Import mail", subtitle: "Bring your history. Imported mail doesn't count toward your sending quota.", border: true }),
        h("div", { className: "em-pane-body" }, h("div", { style: { maxWidth: 820, margin: "0 auto", padding: 24, display: "flex", flexDirection: "column", gap: 16 } },
          h(Dropzone, { title: "Drop .mbox or .eml files", text: "Exports from any mail provider work. Large archives are read on this computer and uploaded in batches.", action: h(Button, { icon: "upload" }, "Choose files") }),
          h(Card, { icon: "archive", title: "work-archive-2019-2025.mbox", description: "4.2 GB · started 12 minutes ago", actions: h("div", { className: "em-row-flex" }, h(Button, { size: "sm", variant: "ghost" }, "Pause"), h(Button, { size: "sm", variant: "ghost" }, "Cancel")) },
            h("div", { style: { display: "flex", flexDirection: "column", gap: 12 } },
              h("div", { className: "em-row-flex", style: { justifyContent: "space-between" } }, h("span", { style: { fontSize: 13, fontWeight: 550 } }, "Importing messages"), h("span", { className: "em-mono", style: { fontSize: 12 } }, "12,480 / 18,902")),
              h(Progress, { value: 66 }),
              h("div", { style: { display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 12 } },
                [["Threads rebuilt", "4,211"], ["Attachments", "2,930"], ["Duplicates skipped", "318"], ["Labels mapped", "14"]].map(function (s) { return h("div", { key: s[0] }, h("div", { className: "em-subtle", style: { fontSize: 12 } }, s[0]), h("div", { className: "em-mono", style: { fontSize: 16, fontWeight: 550 } }, s[1])); })))),
          h(Card, { title: "Options" }, h("div", { style: { display: "flex", flexDirection: "column", gap: 14 } },
            h(Checkbox, { defaultChecked: true, label: "Keep labels and folders", description: "Mapped to EchoMail labels." }),
            h(Checkbox, { defaultChecked: true, label: "Skip messages already in EchoMail", description: "Matched by Message-ID." }),
            h(Checkbox, { label: "Mark everything as read" })))))));
  };

  S.Lists = function () {
    var contacts = [
      { n: "Ines Duarte", e: "ines@studio-duarte.example", s: "Subscribed", t: ["customer"], d: "Nov 28" },
      { n: "Marcus Lee", e: "marcus.lee@example.com", s: "Subscribed", t: ["beta"], d: "Nov 27" },
      { n: "Hana Sato", e: "hana@sato.example", s: "Unsubscribed", t: ["customer"], d: "Nov 20" },
      { n: "Oliver Grant", e: "oliver@grant.example", s: "Bounced", t: [], d: "Nov 18" },
      { n: "Zoe Martin", e: "zoe@martin.example", s: "Subscribed", t: ["customer", "beta"], d: "Nov 15" }
    ];
    var tone = { Subscribed: "success", Unsubscribed: "neutral", Bounced: "danger" };
    return h(AppShell, { active: "lists" },
      h("div", { className: "em-pane em-pane-fill" },
        h(PaneHeader, { title: "Lists", subtitle: "4 lists · 6,214 contacts", border: true }, h(Button, { size: "sm", icon: "upload" }, "Import CSV"), h(Button, { variant: "primary", size: "sm", icon: "plus" }, "Add contact")),
        h(Tabs, { defaultValue: "updates", items: [{ value: "updates", label: "Product updates", count: "4,812" }, { value: "customers", label: "Customers", count: "1,140" }, { value: "beta", label: "Beta testers", count: 212 }, { value: "events", label: "Events", count: 50 }] }),
        h("div", { className: "em-pane-body" }, h("div", { style: { display: "grid", gridTemplateColumns: "minmax(0,1fr) 320px", gap: 16, padding: 20 } },
          h(Card, { flush: true }, h(Table, { columns: [
            { key: "n", label: "Contact", render: function (r) { return h("div", { className: "em-row-flex" }, h(Avatar, { name: r.n, size: 26 }), h("div", null, h("div", { style: { fontWeight: 550 } }, r.n), h("div", { className: "em-mono em-subtle", style: { fontSize: 11.5 } }, r.e))); } },
            { key: "t", label: "Tags", render: function (r) { return h("div", { className: "em-row-flex" }, r.t.map(function (t) { return h(Badge, { key: t, tone: "outline" }, t); })); } },
            { key: "s", label: "Status", render: function (r) { return h(Badge, { tone: tone[r.s], dot: true }, r.s); } },
            { key: "d", label: "Added", muted: true }
          ], rows: contacts })),
          h("div", { style: { display: "flex", flexDirection: "column", gap: 16 } },
            h(Card, { title: "Signup form", description: "Paste on your website. New signups get a confirmation email first." },
              h("div", { style: { display: "flex", flexDirection: "column", gap: 10 } },
                h("div", { className: "em-code" }, "<form action=\"https://api.echomail.app/s/k7Pq\"\n  method=\"post\">\n  <input name=\"email\" type=\"email\">\n  <button>Subscribe</button>\n</form>"),
                h(Button, { size: "sm", icon: "copy", block: true }, "Copy snippet"),
                h(Switch, { label: "Double opt-in", defaultChecked: true }))),
            h(Card, { title: "Segments" }, h("div", { style: { display: "flex", flexDirection: "column", gap: 8, fontSize: 13 } },
              [["Opened in last 30 days", "3,104"], ["Tagged beta", "212"], ["Never opened", "640"]].map(function (s) { return h("div", { key: s[0], className: "em-row-flex", style: { justifyContent: "space-between" } }, h("span", null, s[0]), h("span", { className: "em-mono em-subtle" }, s[1])); }))))))));
  };

  S.BroadcastComposer = function () {
    return h(AppShell, { active: "broadcasts" },
      h("div", { className: "em-pane em-pane-fill" },
        h(PaneHeader, { title: "December product update", subtitle: "Draft · saved just now", border: true },
          h(SegmentedControl, { defaultValue: "desktop", options: [{ value: "desktop", label: "Desktop", icon: "monitor" }, { value: "mobile", label: "Mobile", icon: "phone" }, { value: "dark", label: "Dark", icon: "moon" }] }),
          h(Button, { size: "sm", icon: "flask" }, "Send test"), h(Button, { variant: "primary", size: "sm", icon: "clock" }, "Schedule")),
        h("div", { style: { flex: 1, minHeight: 0, display: "flex" } },
          h("div", { style: { width: 180, flex: "none", borderRight: "1px solid var(--line)", padding: 14, display: "flex", flexDirection: "column", gap: 6 } },
            h("div", { className: "em-label-caps", style: { padding: "0 4px 6px" } }, "Blocks"),
            [["type", "Heading"], ["list", "Text"], ["image", "Image"], ["link", "Button"], ["minus", "Divider"], ["template", "Columns"], ["at", "Footer"]].map(function (b) { return h("div", { key: b[1], className: "em-side-item", style: { boxShadow: "var(--shadow-key)", background: "var(--raised)", border: "1px solid var(--line)" } }, h(Icon, { name: b[0], size: 15 }), b[1], h(Icon, { name: "grip", size: 14, style: { marginLeft: "auto", color: "var(--ink-faint)" } })); })),
          h("div", { className: "em-pane-body", style: { flex: 1, background: "var(--well)", padding: "28px 0" } },
            h("div", { className: "em-paper" },
              h("div", { className: "em-block", style: { paddingTop: 28 } }, h("div", { style: { fontWeight: 700, fontSize: 15, letterSpacing: "-0.01em" } }, "Halcyon")),
              h("div", { className: "em-block is-selected" }, h("span", { className: "em-block-tag" }, "Heading"), h("div", { style: { fontSize: 26, lineHeight: "32px", fontWeight: 650, letterSpacing: "-0.02em" } }, "Shared inboxes are here")),
              h("div", { className: "em-block" }, h("p", { style: { margin: 0, fontSize: 15, lineHeight: "24px", color: "var(--ink-soft)" } }, "Hi {{firstName}}, you can now invite your team to any address, assign threads, and leave notes only your team can see.")),
              h("div", { className: "em-block" }, h("div", { className: "em-feed-art", style: { margin: 0, height: 150, background: "var(--lift)" } }, h("span", { style: { width: 260, height: 260, right: -60, top: -80, borderColor: "var(--ink)" } }), h("span", { style: { width: 160, height: 160, right: 0, top: -30, borderColor: "var(--ink)" } }))),
              h("div", { className: "em-block" }, h(Button, { variant: "primary" }, "Try shared inboxes")),
              h("div", { className: "em-block", style: { paddingBottom: 24 } }, h("hr", { className: "em-sep", style: { margin: "8px 0 12px" } }), h("div", { className: "em-subtle", style: { fontSize: 11.5, lineHeight: "17px" } }, "Halcyon · 12 Rua das Flores, Lisbon · Unsubscribe · Update preferences")))),
          h("div", { style: { width: 300, flex: "none", borderLeft: "1px solid var(--line)", padding: 18, display: "flex", flexDirection: "column", gap: 16, overflow: "auto" } },
            h(Select, { label: "From", defaultValue: "news", options: [{ value: "news", label: "Halcyon <news@halcyon.dev>" }, { value: "me", label: "Alex Morgan <me@halcyon.dev>" }] }),
            h(Select, { label: "Send to", defaultValue: "updates", options: [{ value: "updates", label: "Product updates · 4,812" }, { value: "customers", label: "Customers · 1,140" }] }),
            h(Input, { label: "Subject", defaultValue: "Shared inboxes are here" }),
            h(Input, { label: "Preview text", defaultValue: "Invite your team to any address.", hint: "Shown after the subject in most inboxes." }),
            h(Select, { label: "Replies go to", defaultValue: "me", options: [{ value: "me", label: "me@halcyon.dev inbox" }, { value: "support", label: "support@halcyon.dev" }] }),
            h(Banner, { tone: "success" }, "Unsubscribe link and postal address are included.")))));
  };

  S.BroadcastStats = function () {
    var opens = [62, 88, 100, 74, 51, 40, 33, 28, 22, 18, 16, 14, 12, 10, 9, 8, 8, 7, 6, 6, 5, 5, 4, 4];
    return h(AppShell, { active: "broadcasts" },
      h("div", { className: "em-pane em-pane-fill" },
        h(PaneHeader, { title: "November product update", subtitle: "Sent Tue 25 Nov, 09:00 · Product updates · 4,812 contacts", border: true }, h(Button, { size: "sm", icon: "copy" }, "Duplicate"), h(Button, { size: "sm", icon: "download" }, "Export CSV")),
        h("div", { className: "em-pane-body" }, h("div", { style: { padding: 20, display: "flex", flexDirection: "column", gap: 14 } },
          h("div", { style: { display: "grid", gridTemplateColumns: "repeat(5, 1fr)", gap: 12 } },
            h(StatTile, { label: "Delivered", value: "4,781", delta: "99.4% of sent" }), h(StatTile, { label: "Opened", value: "58.2%", delta: "+4.1 pts vs Oct", trend: "up" }),
            h(StatTile, { label: "Clicked", value: "12.4%", delta: "+1.2 pts vs Oct", trend: "up" }), h(StatTile, { label: "Unsubscribed", value: "14", delta: "0.3%" }), h(StatTile, { label: "Bounced", value: "31", delta: "0.6%", trend: "down" })),
          h("div", { style: { display: "grid", gridTemplateColumns: "minmax(0, 1.4fr) minmax(0, 1fr)", gap: 14 } },
            h(Card, { title: "Opens in the first 24 hours", description: "Per hour, from 09:00 send" },
              h("div", null, h("div", { className: "em-bars", role: "img", "aria-label": "Opens peaked at hour 3 with 100 opens and tailed off" }, opens.map(function (v, i) { return h("i", { key: i, title: v + " opens", style: { height: v + "%" }, className: i > 11 ? "is-dim" : "" }); })),
                h("div", { className: "em-row-flex em-mono em-subtle", style: { justifyContent: "space-between", fontSize: 11, marginTop: 6 } }, h("span", null, "09:00"), h("span", null, "15:00"), h("span", null, "21:00"), h("span", null, "03:00"), h("span", null, "09:00")))),
            h(Card, { title: "Top links", flush: true }, h(Table, { columns: [
              { key: "l", label: "Link", render: function (r) { return h("span", { className: "em-mono em-ellipsis", style: { fontSize: 12, display: "block", maxWidth: 220 } }, r.l); } },
              { key: "c", label: "Clicks", align: "right", num: true }
            ], rows: [{ l: "halcyon.dev/shared-inboxes", c: "412" }, { l: "halcyon.dev/changelog", c: "131" }, { l: "halcyon.dev/pricing", c: "54" }] })))))));
  };

  S.SignIn = function () {
    return h("div", { className: "em-auth" },
      h("div", { className: "em-auth-rings", "aria-hidden": true }, [0, 70, 140, 210, 280].map(function (o, i) { return h("span", { key: i, style: { inset: o, opacity: 0.08 + i * 0.05 } }); })),
      h("div", { className: "em-auth-card" },
        h("div", null, h("div", { className: "em-wordmark", style: { padding: 0, fontSize: 16 } }, "EchoMail"), h("h1", { className: "em-h-title", style: { marginTop: 14 } }, "Welcome back"), h("div", { className: "em-muted", style: { fontSize: 13 } }, "Sign in with your EchoMail username.")),
        h(Input, { label: "Username", defaultValue: "alex", icon: "at" }),
        h(Input, { label: "Password", type: "password", defaultValue: "correct-horse", icon: "lock", trailing: h(IconButton, { icon: "eye", label: "Show password", size: "xs" }) }),
        h(Button, { variant: "primary", size: "lg", block: true }, "Sign in"),
        h("div", { className: "em-row-flex", style: { justifyContent: "space-between", fontSize: 12.5 } },
          h(Button, { variant: "ghost", size: "sm", icon: "key" }, "Forgot password"), h(Button, { variant: "ghost", size: "sm" }, "Use a recovery code")),
        h("hr", { className: "em-sep" }),
        h("div", { className: "em-row-flex", style: { justifyContent: "center", fontSize: 12.5 } }, h("span", { className: "em-muted" }, "New here?"), h(Button, { variant: "soft", size: "sm" }, "Create account"))));
  };

  S.CreateAccount = function () {
    return h("div", { className: "em-auth" },
      h("div", { className: "em-auth-rings", "aria-hidden": true }, [0, 70, 140, 210, 280].map(function (o, i) { return h("span", { key: i, style: { inset: o, opacity: 0.08 + i * 0.05 } }); })),
      h("div", { className: "em-auth-card", style: { width: 480 } },
        h(Steps, { current: 2, steps: ["Connect Resend", "Username", "Recovery codes"] }),
        h("div", null, h("h1", { className: "em-h-title" }, "Save your recovery codes"), h("div", { className: "em-muted", style: { fontSize: 13, lineHeight: "20px", marginTop: 2 } }, "Each code resets your password once, even if you lose access to Resend. We only show them now.")),
        h("div", { className: "em-codes" }, ["K7QP-2M9X", "R4TB-8WJ2", "H2NC-6VZL", "P9DF-3KQS", "W5XA-7RBM", "M8LE-1TGH", "C3VY-9PNQ", "T6JR-4DKW"].map(function (c) { return h("span", { key: c }, c); })),
        h("div", { className: "em-row-flex" }, h(Button, { icon: "copy", block: true }, "Copy"), h(Button, { icon: "download", block: true }, "Save as file")),
        h(Checkbox, { defaultChecked: true, label: "I've stored these somewhere safe" }),
        h(Button, { variant: "primary", size: "lg", block: true, iconRight: "arrowRight" }, "Open my inbox")));
  };

  S.Shortcuts = function () {
    var groups = [
      ["Move around", [["Next / previous", ["J"], ["K"]], ["Open", ["↵"]], ["Back to list", ["Esc"]], ["Next split", ["Tab"]], ["Go to inbox", ["G", "then", "I"]], ["Search", ["/"]], ["Command palette", ["Ctrl", "K"]]]],
      ["Triage", [["Done", ["E"]], ["Reply later", ["L"]], ["Snooze", ["H"]], ["Set aside", ["A"]], ["Star", ["S"]], ["Trash", ["#"]], ["Undo", ["Z"]]]],
      ["Write", [["Compose", ["C"]], ["Reply", ["R"]], ["Reply all", ["Shift", "R"]], ["Forward", ["F"]], ["Send", ["Ctrl", "↵"]], ["Insert template", [";"]], ["New alias", ["Ctrl", "Shift", "A"]]]]
    ];
    return h(AppShell, { active: "inbox", overlay: h("div", { className: "em-overlay is-center" }, h(Dialog, { inline: true, width: 860, title: "Keyboard shortcuts", description: "Press ? anywhere to open this." },
      h("div", { style: { display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 24 } }, groups.map(function (g) {
        return h("div", { key: g[0] }, h("div", { className: "em-label-caps", style: { marginBottom: 8 } }, g[0]),
          g[1].map(function (s) { return h("div", { key: s[0], className: "em-row-flex", style: { justifyContent: "space-between", height: 32, borderBottom: "1px solid var(--line)", fontSize: 13 } }, h("span", null, s[0]), h("span", { className: "em-row-flex", style: { gap: 4 } }, h(Kbd, { keys: s[1] }), s[2] ? h(Kbd, { keys: s[2] }) : null)); }));
      })))) },
      h("div", { className: "em-pane em-pane-list" }, h(ListHead, null), h("div", { className: "em-pane-body" }, h("div", { className: "em-list" }, rows(MAIL, { selected: 1 })))),
      h("div", { className: "em-pane em-pane-fill" }, h(ReaderToolbar), h("div", { className: "em-pane-body" }, h(MayaThread))));
  };

  S.Onboarding = function () {
    return h(AppShell, { active: "inbox", overlay: h("div", { style: { position: "absolute", left: 650, top: 178, zIndex: 30, width: 320 } },
      h("div", { className: "em-card is-raised", style: { padding: 16, display: "flex", flexDirection: "column", gap: 10, animation: "em-pop var(--dur-base) var(--ease-out) both" } },
        h("div", { className: "em-row-flex", style: { justifyContent: "space-between" } }, h(Badge, { tone: "accent" }, "Step 2 of 6"), h(Button, { variant: "ghost", size: "sm" }, "Skip tour")),
        h("div", { style: { fontWeight: 650, fontSize: 15 } }, "Press E to mark this done"),
        h("div", { className: "em-muted", style: { fontSize: 13, lineHeight: "20px" } }, "Done moves the thread out of your inbox without deleting it. Try it on the highlighted message."),
        h("div", { className: "em-row-flex" }, h(Kbd, { keys: ["E"] }), h("span", { className: "em-subtle", style: { fontSize: 12 } }, "or"), h(Button, { size: "sm", icon: "check" }, "Mark done")),
        h(Progress, { value: 33, size: "sm" }))) },
      h("div", { className: "em-pane em-pane-list" }, h(ListHead, { subtitle: "Sample inbox" }), h("div", { className: "em-pane-body" }, h("div", { className: "em-list" }, rows(MAIL.slice(0, 7), { focused: 2, selected: 2, actions: 2 })))),
      h("div", { className: "em-pane em-pane-fill" }, h(ReaderToolbar), h("div", { className: "em-pane-body" }, h(EmptyState, { icon: "keyboard", title: "Learn EchoMail in two minutes", text: "Six steps on a sample inbox. Your real mail stays untouched." }))));
  };

  S.Dialogs = function () {
    return h(AppShell, { active: "aliases", overlay: h(Dialog, { title: "New alias", description: "A private address that forwards to an inbox you choose.", icon: "mask", iconTone: "alias",
      footer: [h(Button, { key: "c" }, "Cancel"), h(Button, { key: "o", variant: "primary", icon: "copy" }, "Create and copy")] },
      h("div", { style: { display: "flex", flexDirection: "column", gap: 14 } },
        h(Input, { label: "Alias", defaultValue: "amber.wave.31", mono: true, trailing: h("span", { className: "em-mono em-subtle", style: { fontSize: 12 } }, "@relay.halcyon.dev"), hint: "Random by default. Type to choose your own." }),
        h(Input, { label: "Label", defaultValue: "Kiln & Co", hint: "What you'll use it for. Helps spot leaks." }),
        h(Select, { label: "Deliver to", defaultValue: "me", options: [{ value: "me", label: "me@halcyon.dev", icon: "inbox" }, { value: "feed", label: "Feed", icon: "newspaper" }, { value: "gmail", label: "alex.m@external mailbox", icon: "external" }] }),
        h(Banner, { tone: "alias" }, "Replies you send go out from the alias. Your real address is never shown."))) },
      h("div", { className: "em-pane em-pane-fill" }, h(PaneHeader, { title: "Aliases", border: true }), h("div", { className: "em-pane-body" }, h("div", { style: { padding: 20, display: "flex", flexDirection: "column", gap: 10 } }, [0, 1, 2, 3, 4, 5].map(function (i) { return h(Skeleton, { key: i, height: 44, radius: 10 }); })))));
  };


  S.SenderInbox = function () {
    var made = useState(false);
    var list = [["Maya Chen","Q1 launch plan, final review","10:42",1],["Jonas Berg","Brand refresh, round two","Mon",1],["Ana Lima","Invoice NW-2291","Fri",0],["Maya Chen","Offsite agenda draft","Thu",0],["Ravi Shah","Access to the shared drive","12 Nov",0]];
    if (!made[0]) {
      return h(AppShell, { active: "inbox", echo: { mode: "New inbox", message: "matching @northwind.studio", keys: [[["1"], "everyone at domain"], [["2"], "only this address"], [["↵"], "create"]] },
        overlay: h("div", { className: "em-overlay", onClick: function (e) { if (e.target.closest(".em-btn-primary")) made[1](true); } }, h(NewInboxSheet, { name: "Maya Chen", company: "Northwind Studio", address: "maya@northwind.studio", domain: "northwind.studio", domainCount: "112 emails from 6 people", addressCount: "48 emails" })) },
        h("div", { className: "em-pane em-pane-list" }, h(ListHead, null), h("div", { className: "em-pane-body" }, h("div", { className: "em-list" }, rows(MAIL, { selected: 1, focused: 1 })))),
        h("div", { className: "em-pane em-pane-fill" }, h(ReaderToolbar), h("div", { className: "em-pane-body" }, h(MayaThread, { reply: false }))));
    }
    return h(AppShell, { active: "northwind", echo: { mode: "Sender inbox", message: "Created Northwind Studio · 112 emails", undo: true } },
      h("div", { className: "em-pane em-pane-list" },
        h(PaneHeader, { title: "Northwind Studio", subtitle: "@northwind.studio · 6 people" }, h(Button, { variant: "ghost", size: "sm", kbd: "E", onClick: function () { made[1](false); } }, "Edit")),
        h("div", { className: "em-row-flex", style: { padding: "4px 14px 8px", flexWrap: "wrap" } }, h("span", { className: "em-chip", style: { paddingLeft: 9 } }, "@northwind.studio", h("span", { className: "em-chip-x" }, h(Icon, { name: "x", size: 12 }))), h("span", { className: "em-chip is-add" }, "+ add sender")),
        h("div", { className: "em-pane-body" }, h("div", { className: "em-list" }, list.map(function (r, i) { return h(MailRow, { key: i, index: i, from: r[0], subject: r[1], snippet: "", time: r[2], unread: !!r[3], selected: i === 1, focused: i === 1 }); })))),
      h("div", { className: "em-pane em-pane-fill" }, h(ReaderToolbar), h("div", { className: "em-pane-body" }, h("div", { className: "em-thread" },
        h("h1", { className: "em-h-display" }, "Brand refresh, round two"),
        h(MessageCard, { from: "Jonas Berg", email: "jonas@northwind.studio", time: "Mon", body: ["Hi Alex,", "Round two of the brand refresh is in the shared folder. We kept the wordmark and tightened the spacing on the icon set.", "Jonas"] })))));
  };

  window.EchoMail = Object.assign(window.EchoMail || {}, {
    Icon: Icon, Button: Button, IconButton: IconButton, Kbd: Kbd, Badge: Badge, Avatar: Avatar, AvatarStack: AvatarStack,
    Field: Field, Input: Input, Textarea: Textarea, Select: Select, Checkbox: Checkbox, RadioGroup: RadioGroup, Switch: Switch,
    SegmentedControl: SegmentedControl, Tabs: Tabs, Pills: Pills, TitleBar: TitleBar, Sidebar: Sidebar, SidebarItem: SidebarItem, AppShell: AppShell, PaneHeader: PaneHeader,
    MailRow: MailRow, SectionHeader: SectionHeader, MessageCard: MessageCard, AttachmentChip: AttachmentChip, RecipientChip: RecipientChip, Composer: Composer,
    Menu: Menu, Tooltip: Tooltip, Dialog: Dialog, Toast: Toast, CommandPalette: CommandPalette, Banner: Banner, Progress: Progress, QuotaMeter: QuotaMeter,
    Skeleton: Skeleton, EmptyState: EmptyState, Card: Card, StatTile: StatTile, Table: Table, ScreenerCard: ScreenerCard, CalendarCard: CalendarCard,
    FeedItem: FeedItem, TriageBar: TriageBar, NoteCard: NoteCard, Dropzone: Dropzone, Steps: Steps, EchoLine: EchoLine, Shape: Shape, NewInboxSheet: NewInboxSheet,
    icons: Object.keys(I), sample: { mail: MAIL }, screens: S
  });
})();
