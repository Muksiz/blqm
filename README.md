# blqm

**b**luetooth **l**ink **q**uality **m**onitor — a TUI for Linux, named for
the HCI `Read Link Quality` command at its core. Polls `Read RSSI`, `Read Link
Quality`, `Read Transmit Power Level` and `Read AFH Channel Map` for
a connected BR/EDR device (e.g. SBC-XQ headphones) — every 250 ms by default —
and shows a live, centered dashboard in the terminal: status-colored history
charts and a spectrum-colored channel map.

```
╭─ blqm ─────────────────────────────────────────────────────────────╮
│ ♪ Focal Bathys                                       SBC-XQ · A2DP │
│ 2C:27:9E:72:3E:B4 · hci0 · handle 11                     ████░ 80% │
├────────────────────────────────────────────────────────────────────┤
│ ▍RSSI  0 dB                             min -14 · avg -1.6 · max 3 │
│  +10 ┤                                                             │
│      │╌╌╌╌╌╌╌╌╌╌╌▁▁▃▃▃▄▄▅▅▅▇▇▇▇▇╌╌╌╌╌╌╌╌╌╌▃▃▁▁╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌▁▁▃▃▃ │
│      │▇▇▇▇▇▇▇▇██ ███████████████          ███████▇▇▇▇▇▇▇▇▇████████ │
│      │██████████ ███████████████▄▄▄▄▃▃▃▁▁ ████████████████████████ │
│  -20 ┤██████████·█████████████████████████████████████████████████ │
│                                                                    │
│ ▍LINK QUALITY  254 / 255             min 170 · avg 240.8 · max 255 │
│  255 ┤▄▃▃▃▃▃▄▄▄▅╌▅▆▆▇███████████╌╌╌╌╌╌╌╌╌╌▇▆▆▅▅▅▄▄▄▃▃▃▃▄▄▄▄▅▅▅▆▆▇█ │
│      │██████████ ███████████████          ████████████████████████ │
│      │██████████ ███████████████          ████████████████████████ │
│      │██████████ ███████████████████▇▇▆▆▆▅████████████████████████ │
│  128 ┤██████████·█████████████████████████████████████████████████ │
├────────────────────────────────────────────────────────────────────┤
│ ▍RADIO  tx power +4 dBm                hopping on 41 / 79 channels │
│       ████···················████████████████▌                     │
├────────────────────────────────────────────────────────────────────┤
│ up 00:23 · 90 samples · dips 9 · 250ms            [q]uit · [r]eset │
╰────────────────────────────────────────────────────────────────────╯
```

Chart columns are colored by status — green while the link is healthy,
yellow/red as it degrades — with a bright cap over a dim area fill, so the
value reads as a line. A faint dashed line marks each chart's threshold:
RSSI 0 (the golden receive range) and LQ 230 (below it, audible dips). The
AFH map is colored by position in the 2.4 GHz band, and the battery bar
fills like a fuel gauge. Charts grow to fill whatever height the terminal
has.

No root needed: it talks to a raw HCI socket directly (via `bun:ffi`), and the
kernel allows these status commands unprivileged. No dependencies. Uses
`bluetoothctl` (BlueZ) for discovery/battery and `pw-dump` (PipeWire) for the
active codec.

## Usage

```bash
bun index.ts                    # monitor the single connected device
bun index.ts 38:18:4C:11:22:33  # monitor a specific device
bun index.ts -i 1000            # slow the polling down to once a second
bun index.ts --once             # one scriptable reading:
                                #   rssi=0 lq=255 tx=8 afh=23/79 codec=sbc_xq
bun index.ts | tee link.log     # non-TTY output is plain timestamped lines
```

Keys: `q` quit · `r` reset history and stats.

## Reading the numbers

- **RSSI** (BR/EDR) is *not* absolute signal strength: it is dB relative to the
  controller's "golden receive range". `0` means inside the range (good);
  negative means below it.
- **Link quality** is the controller's 0–255 estimate; `255` is a clean link.
  Sustained drops correlate with SBC-XQ glitches — the footer counts "dips"
  (samples below 230).
- **AFH map** shows which of the 79 BR/EDR channels the link hops on. The
  controller excludes channels with interference (busy Wi-Fi, etc.), so few
  lit channels means a crowded 2.4 GHz band.
- **TX power** is the current transmit power level for the link in dBm.

## Development

```bash
bun test          # unit tests for the HCI parsing and TUI rendering
bunx tsc --noEmit # typecheck
```

Layout: `hci.ts` raw HCI socket via FFI · `system.ts` BlueZ/PipeWire metadata ·
`tui.ts` pure rendering · `index.ts` CLI entry and poll loop.
