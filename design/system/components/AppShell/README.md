# AppShell

Window layout: TitleBar on top, Sidebar on the left, one rounded `sheet` (`radius-lg`, `line` border) holding the panes, and the EchoLine along the bottom. All chrome sits on `window`.

- Props: `active` (sidebar key), `sidebar={false}` for Focus mode, `echo` (EchoLine props), `overlay` for dialogs and the command line, `children` (panes).
- Panes: `.em-pane-list` (404px, `list-w`) and `.em-pane-fill`. Minimum window 1024 × 640.
