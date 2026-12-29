# Compass Fast

**This is a modified version of [MongoDB Compass at 0c8a4df78](https://github.com/mongodb-js/compass/commit/0c8a4df78ed42eaf17d9b0e947e711937ca44400), modified in December 2026. Like the original, it is licensed under [SSPL v1](LICENSE). The full source is in this repository.**

I wanted Compass to open faster, scroll smoothly and stop using CPU when I leave a bunch of tabs open.

https://github.com/user-attachments/assets/e48e97d9-5a80-45d5-be5c-7843c80ecf60

The startup times in the video (2.46 s and 0.47 s) come from a real recording on the same laptop, one app after the other in a small window. Both apps had been opened before. The table below was measured in a full 4K window, so its startup times are higher.

Telemetry, AI and Insights are off. Compass Fast keeps its own settings and connections, so it can sit next to official Compass.

## Install

Get the file for your system from the [latest release](https://github.com/ChiragM999/compass/releases/latest).

| System                | File                                          |
| --------------------- | --------------------------------------------- |
| Debian, Ubuntu        | `compass-fast_1.54.1_amd64.deb`               |
| Fedora, openSUSE      | `compass-fast-1.54.1.x86_64.rpm`              |
| Windows               | `compass-fast-1.54.1-win32-x64.exe` or `.msi` |
| macOS (Apple silicon) | `compass-fast-1.54.1-darwin-arm64.dmg`        |

The installers are unsigned, so Windows and macOS will warn you. I use it on Linux. The Windows and macOS builds come straight from GitHub Actions and I haven't tried them.

**It never updates itself.** Security fixes for Electron and Compass only reach you when you install a newer version.

## What's different

### Safer edits

- **Production lock.** Right-click a saved connection and choose **Mark as Production**. Writes are blocked until you type the connection name, which unlocks them in that window for 15 minutes. Disconnecting or restarting locks it again.
- **Conflict review.** If someone else changed the document while you were editing, you see your values next to theirs before saving. Their changes to other fields are kept.
- Refresh, paging, Find and closing a tab ask before dropping open edits.
- A saved bulk update opened from My Queries keeps its filter. In official Compass 1.54.1 it could update the whole collection.
- Numbers, dates, ObjectIds and UUIDs keep their type when you edit.

**The embedded shell can still write to a locked connection.** The lock lives in this profile only, so mark every saved connection separately, even when two point to the same server. It can't cancel writes that were already sent. For protection on the server, use a read-only database role.

### Follow an ID

- Click an ID to preview the document it points to, or Ctrl/Cmd+click to open it. Click an `_id` to find what uses it.
- Open linked documents in place, inside the document you're reading.
- Paste an ID into Ctrl+P to look for it in every collection of the current database.

The links come from your Data Modeling diagrams or a small JSON file.

### Queries

- Switch single conditions of a filter off and on without deleting them.
- Paste a list of IDs into an empty filter to search for all of them.
- Use date shortcuts like Today or Last 7 days, and add your own in Settings.
- See why a filter is invalid.
- Search older queries. You choose how many to keep, and whether to store their values.
- Open the same query on another connection.
- Keep an explain plan and compare it with the next one.

### Documents and Table view

- Ctrl+F searches the documents on the page.
- Choose which fields to show, or count the values of a field.
- Table view is rebuilt on TanStack Table and Virtual. Pin columns and move around with the keyboard. Compact rows are optional.
- CSV import reads rows in batches and preserves leading zeros.

### Large diagrams

- Explore one collection at a time and follow its links, browse groups, or switch to the full map.
- Automatic sampling decides how many documents to read per collection. The analysis log shows the progress.
- Export the current view as a PNG.

In my test a database with 380 collections was analysed in 25 seconds.

### Tabs and keyboard

| Keys                  | What it does                                     |
| --------------------- | ------------------------------------------------ |
| Ctrl+P                | Go to a tab, database, collection, pin or recent |
| Ctrl+Shift+P          | Command palette                                  |
| Ctrl+\\               | Split view, two tabs side by side                |
| Ctrl+Alt+Left / Right | Move the tab to the other side                   |
| Ctrl+1 / Ctrl+2       | Focus a side                                     |
| Ctrl+Tab              | Hold Ctrl and tap Tab to switch tabs             |
| Ctrl+Shift+T          | Reopen a closed tab                              |
| Ctrl+B                | Show or hide the sidebar                         |

Middle-click closes a tab. Aggregations open at the last stage.

## What I made faster

I measured each change when I made it, against official Compass or my build just before it. They come from different builds, so don't add them up. The [release notes](https://github.com/ChiragM999/compass/releases/latest) have the full list.

| Area                          | What changed                                                                      |                     Result |
| ----------------------------- | --------------------------------------------------------------------------------- | -------------------------: |
| Startup                       | Compiled code is cached instead of compiling about 21 MB of JavaScript every time |             2,454 → 856 ms |
| Connecting                    | The database helper starts early                                                  |               694 → 345 ms |
| Opening a large collection    | Documents show up before the statistics arrive                                    |             1,268 → 445 ms |
| Running a query               | Less work per result                                                              |               890 → 291 ms |
| Opening Table view            | TanStack Table and Virtual instead of AG Grid                                     |               277 → 101 ms |
| Switching tabs                | Only what changed is redrawn                                                      |                 66 → 32 ms |
| Typing in a 20-stage pipeline | Other stages stay untouched                                                       |      16.5 → 3.0 ms per key |
| Large explain plans           | Faster tree                                                                       |             1,505 → 242 ms |
| Schema with 300 fields        | No timers or long text copies                                                     |             4,966 → 960 ms |
| Creating a diagram            | Data Modeling reuses its analysis                                                 |               45.3 → 8.2 s |
| Opening the shell             | The session starts on demand                                                      |         630 → about 200 ms |
| Shell memory                  | No Babel for ordinary commands                                                    |                202 → 93 MB |
| Importing 10,000 CSV rows     | Rows are read in groups                                                           |             1,928 → 639 ms |
| Exporting 200,000 documents   | Smaller steps, so the window stays responsive                                     | longest freeze 550 → 17 ms |
| Remote servers                | Replies are compressed                                                            |    one page 4,866 → 585 KB |

Closed tabs really free their memory, and hidden tabs stop polling the server.

## Bugs I fixed

- On encrypted or sharded collections, an edit that lost against someone else's change was shown as saved.
- Writes the server did not confirm were shown as successful.
- A slow old search could replace the results of a newer one.
- A double-click could insert a document twice.
- Passwords and addresses from connections stay out of the logs.
- A failed import now tells you how many documents were written.
- Disabled aggregation stages keep their comments, and explain plans include later stages and the slowest shard.
- The app asks before closing a shell with a draft or a running command.

## Official Compass vs Compass Fast

I ran the same 169 steps with up to 31 tabs on an i5-13500H laptop (P-cores, 4K at 120 Hz). These are medians of three runs, except for memory at startup, which uses five launches. The fork used a warmed startup cache.

| Measure                                  | Official Compass 1.54.1 | Compass Fast |
| ---------------------------------------- | ----------------------: | -----------: |
| Startup                                  |                2,795 ms |       885 ms |
| Memory at startup                        |                 609 MiB |      358 MiB |
| CPU time over 30 s with Performance open |                  35.1 s |        3.0 s |
| CPU time over 30 s idle with 30 tabs     |                   2.7 s |        0.2 s |
| Memory with 31 tabs open                 |               2,075 MiB |      860 MiB |
| CPU time, all 169 steps                  |                   311 s |        164 s |
| Highest memory measured after a step     |               2,423 MiB |    1,414 MiB |
| Memory after closing all tabs            |               1,162 MiB |      964 MiB |
| Garbage created                          |              14,573 MiB |    2,510 MiB |
| GC pauses                                |                4,986 ms |       947 ms |
| React renders                            |                   1.73M |        0.30M |
| Elapsed time                             |                   314 s |        257 s |
| Energy                                   |                 3,072 J |      2,188 J |
| JSON scroll, average fps                 |                       7 |          106 |
| Table scroll, average fps                |                      15 |           98 |
| Schema scroll, average fps               |                      47 |          106 |
| List scroll, average fps                 |                      80 |          101 |

These numbers come from my Linux build of 22 December, before the diagram tools, conflict review and the Production lock. I haven't benchmarked the installers.

Some things got slower. The first time you open Export to Language takes about 40 ms longer. Exporting a small collection to JSON takes 0.15 to 0.2 s longer. If you fling through Schema very fast you can see fields appear a frame late.

## Known issues

- Some replacements need a separate read before the write. A change made in between can still be missed.
- Some chained method calls in filters are now rejected. This comes from the stricter parser in upstream Compass.
- CSV import skips blank rows without counting them. In a file with one column, that drops every empty value.

## Build from source

Use Node.js 24.24.0, npm 11.16.0 and the native build tools for your OS. Linux packages need fakeroot and rpmbuild. Windows installers need WiX 3 on PATH. From the repository root in a Unix shell or Git Bash, run

```sh
env COMPASS_FAST_UNSIGNED=1 HADRON_DISTRIBUTION=compass npm run bootstrap-ci
env COMPASS_FAST_UNSIGNED=1 HADRON_DISTRIBUTION=compass COMPASS_REACT_COMPILER=1 npm run package-compass
```

Installers land in `packages/compass/dist/`. See the [fork changelog](CHANGELOG-FAST.md) and [upstream project](https://github.com/mongodb-js/compass).

Compass Fast is not affiliated with or endorsed by MongoDB, Inc. MongoDB and Compass are trademarks of MongoDB, Inc.
