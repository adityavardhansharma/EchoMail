# NewInboxSheet

Turns a sender into its own inbox under Senders in the sidebar. Opened with B on a selected email, from the row menu, or the command line.

- Props: `name`, `company`, `address`, `domain`, `domainCount`, `addressCount`, `sharedProvider` (true for gmail.com, outlook.com and similar: only the exact address can be picked), `value` / `defaultValue` (`domain` | `address`), `onChange`.
- Custom domains default to the whole domain; shared providers default to the address.
- Shows the live match count before creating. Options: keep in main inbox (on), include my replies (on).
- Every option card is an `.em-opt`: the chosen one gets an `ink` dot and a soft `ring`.
