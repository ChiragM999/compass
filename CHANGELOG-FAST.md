# Compass Fast changes

December 2026 · Includes upstream changes through [0c8a4df78](https://github.com/mongodb-js/compass/commit/0c8a4df78ed42eaf17d9b0e947e711937ca44400).

## New in v1.54.1-fast.5

- Mark a saved connection as Production to lock writes in the desktop UI. Type the connection name to unlock for 15 minutes. Disconnecting or restarting locks it again. Blocked writes require a retry. Shell commands can still write.
- Review conflicting edits before saving. Some replacements require a separate read before the write, so a simultaneous change can still slip through.
- Search the current page of documents (Ctrl+F), choose fields, count values and compare explain plans.
- Open linked documents in place, inside the document you are reading.
- Paste an ID into Ctrl+P to look for it in every collection of the current database.
- Switch single filter conditions off and on, paste a list of IDs into the filter and use date shortcuts. An invalid filter now says why.
- Search older queries, choose how many to keep and whether to store their values. Open the same query on another connection.
- Suggest filter values from a local file (Settings).
- Follow links, browse groups and export the current view as a PNG in large diagrams. Automatic sampling and the analysis log help track progress.
- Merge upstream updates including Electron 45.8.2 and a stricter query parser. Some chained method calls in filters are now rejected.

## New in v1.54.1-fast.4

- ID links: click an ID to preview the linked document, open it here or beside, or see where it is used
- Settings regrouped into General, Appearance, Data, Connections, Proxy, and Privacy & Safety, with clearer labels
- Up and Down arrows move through the Ctrl+Tab list
- Documents and Aggregations stay loaded when you switch between them
- Open a collection before its statistics arrive
- Keep the filter of a saved bulk update opened from My Queries. Before, it could update the whole collection
- Keep the type of numbers, dates, ObjectIds and UUIDs when a row scrolls away or Enter submits the insert dialog
- Report an edit that lost against another change on encrypted or sharded collections, instead of showing it as saved
- Ask before Refresh, paging, Find, Reset or closing a tab drops open edits
- Show writes the server did not confirm as unconfirmed

## Round before

- Start when settings cannot be saved (`bfcb92a5b`)
- Name the risky options in a connection link, never their values (`c00f2e2a9`)
- Save closes the dialog for a connection opened from the command line (`b645a4eaa`)
- Drop cancelled edits from the JSON view (`b0326232a`)
- List the collections of six databases at a time (`37b258ea0`)
- Scroll very wide tables sideways without rebuilding columns (`eb11a6037`)
- Scroll the table with less work per frame (`9768fcd98`)
- Close many tabs faster (`123d1e5af`)
- Fix the render error when a Documents tab closes (`07ff61976`)
- Take the first Performance reading right away (`c23e0f100`)
- Load Export to Language and Data Modeling on hover (`6caac44e9`)
- Open the menu on a second right-click at the same spot (`4ffb1ea8d`)
- Open Explain and Export to Language faster with many tabs open (`c9578db90`)
- Keep unchanged rows when the collection list updates (`f83f9c22d`)

## Behaves differently from Compass

- CSV import skips blank rows without counting them. In a file with one column, that drops every empty value. A broken quote fails the row or the header.
- Copy as EJSON writes canonical EJSON (`$numberInt` and so on).
- Casting to Int32 or Int64 rejects fractions instead of cutting them off.
- Schema date charts use UTC. The Performance collection list hides idle rows.
- The app never updates itself.

## Startup and memory

- Build feature flags and time zones on demand (`1df34bc9d`)
- Release closed stores and discard old query results (`02837dfff`)
- Cache compiled scripts and open the window early (`52d8bcab2`)
- Wire the fast entry point and utility lifetimes (`ef1c49aaa`)

## Navigation

- Add split tab strips and a keyboard switcher (`0294bff87`)
- Add split groups and reopen closed tabs (`5b046fb64`)
- Search tabs and collections and run commands (`0b4ae8c62`)
- Show independent panes with retained tabs (`869300f56`)
- Expose compact rows and hide unused controls (`1083b3b25`)

## Documents

- Match bulk writes to preview collation and filter (`c26328d27`)
- Show lightweight JSON while scrolling (`24f0c7732`)
- Add per-path column pins and table keyboard navigation (`8af29d0a4`)
- Replace AG Grid with a virtual TanStack table (`35dff3645`)

## Queries and transfers

- Traverse large plans and include the slowest shard (`4628208fc`)
- Mount stages while idle and narrow redraws (`6b9177533`)
- Preserve padded fields, long numbers and line breaks (`29f726ede`)
- Yield between smaller batches of documents (`6d3cd98dc`)
- Read CSV in groups and stop on write errors (`c7b44c98c`)
- Avoid timers and long string copies during analysis (`e7c640d9f`)

## Connections and shell

- Redact errors and avoid duplicate connection work (`355413b67`)
- Keep saved profiles and backups consistent (`89d9192a9`)
- Bundle a smaller worker with tsrs completions (`5d99d518b`)
- Start sessions on demand and protect pending input (`e11a1f8e2`)
- Pause hidden polling and bound sample history (`a38504124`)

## Desktop releases

- Draw the bolt compass and installer artwork (`46999c77a`)
- Isolate Compass Fast and disable the stock updater (`ca6459b2b`)
- Build unsigned Compass Fast installers for draft releases (`bef9c6301`)
