#!/usr/bin/env bun
// blqm — Bluetooth link-quality TUI for Linux.
// Polls HCI Read RSSI / Read Link Quality / Read Transmit Power Level /
// Read AFH Channel Map for a connected BR/EDR device.
import { HciSocket } from "./hci";
import {
  type BtDevice,
  battery,
  codecInfo,
  connectedDevices,
  prettyCodec,
  prettyProfile,
} from "./system";
import { type UiState, renderFrame } from "./tui";

const HISTORY = 600;
const DIP_THRESHOLD = 230; // LQ below this correlates with audible glitches
const META_REFRESH_MS = 10_000; // battery/codec poll cadence (spawns subprocesses)

function usage(): void {
  console.log(`blqm — Bluetooth link-quality monitor

Usage: bun index.ts [MAC] [options]

Without a MAC, monitors the single connected device (errors if several).

Options:
  -i, --interval <ms>   poll interval, default 250
  -d, --dev <n|hciN>    HCI adapter, default hci0
      --once            print one reading and exit
  -h, --help            show this help

Readings (BR/EDR):
  RSSI  dB relative to the "golden receive range"; 0 means inside it (good),
        negative means below it. Not an absolute signal strength.
  LQ    link quality 0-255 as reported by the controller; 255 is a clean link.
        Falling LQ correlates with SBC-XQ glitches/dropouts.
  AFH   which of the 79 BR/EDR channels the link hops on; the controller
        excludes channels with interference (e.g. busy Wi-Fi).

Keys: q quit, r reset history/stats.`);
}

interface Args {
  mac?: string;
  interval: number;
  devId: number;
  once: boolean;
}

function parseArgs(argv: string[]): Args {
  const args: Args = { interval: 250, devId: 0, once: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "-h" || a === "--help") {
      usage();
      process.exit(0);
    } else if (a === "-i" || a === "--interval") {
      args.interval = Math.max(100, Number(argv[++i]));
      if (!Number.isFinite(args.interval)) fail(`bad interval`);
    } else if (a === "-d" || a === "--dev") {
      const d = Number(argv[++i]?.replace(/^hci/, ""));
      if (!Number.isInteger(d) || d < 0) fail(`bad adapter: ${argv[i]}`);
      args.devId = d;
    } else if (a === "--once") {
      args.once = true;
    } else if (/^(?:[0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$/.test(a)) {
      args.mac = a.toUpperCase();
    } else {
      fail(`unknown argument: ${a} (try --help)`);
    }
  }
  return args;
}

function fail(msg: string): never {
  console.error(`blqm: ${msg}`);
  process.exit(1);
}

async function pickDevice(mac?: string): Promise<BtDevice> {
  const devices = await connectedDevices();
  if (mac) return devices.find((d) => d.mac === mac) ?? { mac, name: mac };
  if (devices.length === 1) return devices[0]!;
  if (devices.length === 0) fail("no connected Bluetooth devices");
  console.error("blqm: several devices connected, pass a MAC:");
  for (const d of devices) console.error(`  ${d.mac}  ${d.name}`);
  process.exit(1);
}

async function main(): Promise<void> {
  const args = parseArgs(Bun.argv.slice(2));
  const device = await pickDevice(args.mac);
  const hci = new HciSocket(args.devId);

  const state: UiState = {
    name: device.name,
    mac: device.mac,
    devId: args.devId,
    handle: null,
    codec: null,
    profile: null,
    battery: null,
    txPower: null,
    afh: null,
    rssi: [],
    lq: [],
    dips: 0,
    samples: 0,
    startedAt: Date.now(),
    intervalMs: args.interval,
  };

  const sample = () => {
    state.handle = hci.connHandle(device.mac);
    const h = state.handle;
    const rssi = h !== null ? hci.readRssi(h) : null;
    const lq = h !== null ? hci.readLinkQuality(h) : null;
    state.txPower = h !== null ? hci.readTxPower(h) : null;
    state.afh = h !== null ? hci.readAfhMap(h) : null;
    state.rssi.push(rssi);
    state.lq.push(lq);
    if (state.rssi.length > HISTORY) state.rssi.shift();
    if (state.lq.length > HISTORY) state.lq.shift();
    state.samples++;
    if (lq !== null && lq < DIP_THRESHOLD) state.dips++;
    return { rssi, lq };
  };

  const refreshMeta = () => {
    battery(device.mac).then((b) => (state.battery = b));
    codecInfo(device.mac).then((ci) => {
      state.codec = ci ? prettyCodec(ci.codec) : null;
      state.profile = ci?.profile ? prettyProfile(ci.profile) : null;
    });
  };

  if (args.once) {
    const { rssi, lq } = sample();
    if (state.handle === null) fail(`${device.mac} is not connected`);
    const ci = await codecInfo(device.mac);
    const afh = state.afh ? state.afh.channels.filter(Boolean).length : "?";
    console.log(
      `rssi=${rssi ?? "?"} lq=${lq ?? "?"} tx=${state.txPower ?? "?"} afh=${afh}/79 codec=${ci?.codec ?? "?"}`,
    );
    hci.close();
    return;
  }

  if (!process.stdout.isTTY) {
    for (;;) {
      const { rssi, lq } = sample();
      console.log(
        `${new Date().toISOString()} ${device.mac} rssi=${rssi ?? "?"} lq=${lq ?? "?"} tx=${state.txPower ?? "?"}`,
      );
      await Bun.sleep(args.interval);
    }
  }

  // TUI mode: alternate screen, hidden cursor, raw keys.
  const draw = () =>
    process.stdout.write(
      renderFrame(state, process.stdout.columns ?? 80, process.stdout.rows ?? 24),
    );
  const cleanup = () => {
    process.stdout.write("\x1b[?25h\x1b[?1049l");
    if (process.stdin.isTTY) process.stdin.setRawMode(false);
    hci.close();
  };
  const quit = () => {
    cleanup();
    process.exit(0);
  };

  process.stdout.write("\x1b[?1049h\x1b[?25l");
  process.on("SIGINT", quit);
  process.on("SIGTERM", quit);
  process.stdout.on("resize", draw);
  if (process.stdin.isTTY) {
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.on("data", (key: Buffer) => {
      const k = key.toString();
      if (k === "q" || k === "\x03") quit();
      if (k === "r") {
        state.rssi.length = 0;
        state.lq.length = 0;
        state.dips = 0;
        state.samples = 0;
        state.startedAt = Date.now();
        draw();
      }
    });
  }

  refreshMeta();
  let lastMeta = Date.now();
  for (;;) {
    sample();
    if (Date.now() - lastMeta >= META_REFRESH_MS) {
      refreshMeta();
      lastMeta = Date.now();
    }
    draw();
    await Bun.sleep(args.interval);
  }
}

if (import.meta.main) {
  await main();
}
