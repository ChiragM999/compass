# Compass Fast

**This is a modified version of [MongoDB Compass at 0c8a4df78](https://github.com/mongodb-js/compass/commit/0c8a4df78ed42eaf17d9b0e947e711937ca44400), modified in December 2026. Like the original, it is licensed under [SSPL v1](LICENSE). The full source is in this repository.**

I wanted Compass to open faster, scroll smoothly and stop using CPU when I leave a bunch of tabs open.

https://github.com/user-attachments/assets/e48e97d9-5a80-45d5-be5c-7843c80ecf60

The startup times in the video (2.46 s and 0.47 s) come from a real recording on the same laptop, one app after the other in a small window. Both apps had been opened before. The table below was measured in a full 4K window, so its startup times are higher.

Download the unsigned installer for your system from [GitHub Releases](https://github.com/ChiragM999/compass/releases). Compass Fast keeps its own settings and saved connections. Telemetry, AI and Insights are off.

**It never updates itself.** Security fixes for Electron and Compass only reach you when you install a newer version from that page.

## What's different

- Right-click a saved connection and choose **Mark as Production** to lock writes in the desktop UI. Type the connection name to unlock writes in that window for 15 minutes. Mark each saved connection separately, even when two point to the same server.
- Review conflicting edits before saving. If another change is detected during review, Compass asks again.
- Explore large diagrams one collection at a time, browse groups, or switch to the full map. Follow sampling progress in the analysis log.
- Split two tabs side by side. Drag between groups, move a tab with Ctrl+Alt+Left or Right, and focus a side with Ctrl+1 or Ctrl+2.
- Click an ID to preview the document it points to, or Ctrl/Cmd+click to open it. Click an `_id` to find what uses it.
- Press Ctrl+P for tabs, databases, collections, pins and recents. Ctrl+Shift+P opens the command palette.
- Hold Ctrl and tap Tab to cycle through a group. Middle-click to close a tab and Ctrl+Shift+T to reopen it. Ctrl+B toggles the sidebar.
- Table view uses TanStack Table and Virtual. Pin columns per tab and nested path. The root `_id` starts pinned. Compact rows are optional.
- Aggregations open at the last stage. CSV import handles rows in batches and preserves leading zeros.

**The embedded shell can still write.** The Production setting is local to this profile. It does not change MongoDB permissions or cancel writes already sent. Use a read-only database role when you need server-enforced protection.

## What I measured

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

These measurements come from an earlier Linux build, before the new diagram tools and Production protection. The release installers were not benchmarked.

Some things got slower. The first time you open Export to Language takes about 40 ms longer. Exporting a small collection to JSON takes 0.15 to 0.2 s longer. If you fling through Schema very fast you can see fields appear a frame late.

## Build from source

Use Node.js 24.24.0, npm 11.16.0 and the native build tools for your OS. Linux packages need fakeroot and rpmbuild. Windows installers need WiX 3 on PATH. From the repository root in a Unix shell or Git Bash, run

```sh
env COMPASS_FAST_UNSIGNED=1 HADRON_DISTRIBUTION=compass npm run bootstrap-ci
env COMPASS_FAST_UNSIGNED=1 HADRON_DISTRIBUTION=compass COMPASS_REACT_COMPILER=1 npm run package-compass
```

Installers land in `packages/compass/dist/`. See the [fork changelog](CHANGELOG-FAST.md) and [upstream project](https://github.com/mongodb-js/compass).

Compass Fast is not affiliated with or endorsed by MongoDB, Inc. MongoDB and Compass are trademarks of MongoDB, Inc.
