# Compass Fast changes

December 2026 · Highlights since upstream `f0df50e53`.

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
