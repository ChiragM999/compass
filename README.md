# Compass Fast

**This is a modified version of [MongoDB Compass at f0df50e53](https://github.com/mongodb-js/compass/commit/f0df50e53), modified in December 2026. Like the original, it is licensed under [SSPL v1](LICENSE). The full source is in this repository.**

I wanted Compass to open faster, scroll smoothly and stop using CPU when I leave a bunch of tabs open.

Download the unsigned installer for your system from [GitHub Releases](https://github.com/ChiragM999/compass/releases). Compass Fast keeps its own settings and saved connections. Get updates from the same page. Auto-update, telemetry, AI and Insights are off.

## What's different

- Split two tabs side by side. Drag between groups, move a tab with Ctrl+Alt+Left or Right, and focus a side with Ctrl+1 or Ctrl+2.
- Press Ctrl+P for tabs, databases, collections, pins and recents. Ctrl+Shift+P opens the command palette.
- Hold Ctrl and tap Tab to cycle through a group. Middle-click to close a tab and Ctrl+Shift+T to reopen it. Ctrl+B toggles the sidebar.
- Table view uses TanStack Table and Virtual. Pin columns per tab and nested path. The root `_id` starts pinned. Compact rows are optional.
- Aggregations open at the last stage. CSV import handles rows in batches and preserves leading zeros.

## What I measured

I ran the same 163 steps with up to 31 tabs on an i5-13500H laptop (P-cores, 4K at 120 Hz). These are medians of three runs, except for startup memory, which uses five launches. The fork build used a warmed startup cache.

| Measure | Official Compass 1.54.1 | Compass Fast |
|---|---:|---:|
| Startup | 2,849 ms | 777 ms |
| Memory at startup | 611 MiB | 362 MiB |
| CPU time over 30 s with Performance open | 36.3 s | 2.6 s |
| Memory with 31 tabs open | 2,100 MiB | 863 MiB |
| CPU time, all 163 steps | 286 s | 156 s |
| Highest memory measured after a step | 2,596 MiB | 1,493 MiB |
| Memory after closing all tabs | 1,199 MiB | 954 MiB |
| Garbage created | 14,169 MiB | 2,636 MiB |
| GC pauses | 4,479 ms | 1,020 ms |
| React renders | 1.48M | 0.42M |
| Elapsed time | 256 s | 206 s |
| Energy | 2,588 J | 1,837 J |
| JSON scroll, average fps | 7 | 105 |
| Table scroll, average fps | 16 | 79 |
| Schema scroll, average fps | 47 | 107 |
| List scroll, average fps | 80 | 102 |

Two things got slower. Table view can stutter when scrolling sideways across very wide collections, and aggregation preview took about 7% longer.

## Build from source

Use Node.js 24.24.0, npm 11.16.0 and the native build tools for your OS. Linux packages need fakeroot and rpmbuild. Windows installers need WiX 3 on PATH. From the repository root in a Unix shell or Git Bash, run

```sh
env COMPASS_FAST_UNSIGNED=1 HADRON_DISTRIBUTION=compass npm run bootstrap-ci
env COMPASS_FAST_UNSIGNED=1 HADRON_DISTRIBUTION=compass COMPASS_REACT_COMPILER=1 npm run package-compass
```

Installers land in `packages/compass/dist/`. See the [fork changelog](CHANGELOG-FAST.md) and [upstream project](https://github.com/mongodb-js/compass).

Compass Fast is not affiliated with or endorsed by MongoDB, Inc. MongoDB and Compass are trademarks of MongoDB, Inc.
