import { test, expect } from "bun:test";
import { macToBdaddr, parseCommandComplete, afhChannels, OP_READ_RSSI } from "./hci";
import { parseConnectedDevices, parseBattery, findCodec, prettyCodec, prettyProfile } from "./system";
import { renderChart, renderFrame, visWidth, lr, type UiState, type Zone } from "./tui";

test("macToBdaddr reverses byte order", () => {
  expect(macToBdaddr("AA:BB:CC:DD:EE:FF")).toEqual(
    new Uint8Array([0xff, 0xee, 0xdd, 0xcc, 0xbb, 0xaa]),
  );
});

test("macToBdaddr rejects malformed addresses", () => {
  expect(() => macToBdaddr("AA:BB:CC:DD:EE")).toThrow();
  expect(() => macToBdaddr("AA:BB:CC:DD:EE:GG")).toThrow();
});

test("parseCommandComplete extracts opcode, status and params", () => {
  // Command Complete for Read RSSI (0x1405): handle 0x000b, rssi -4
  const pkt = new Uint8Array([0x04, 0x0e, 0x07, 0x01, 0x05, 0x14, 0x00, 0x0b, 0x00, 0xfc]);
  const evt = parseCommandComplete(pkt);
  expect(evt).not.toBeNull();
  expect(evt!.opcode).toBe(OP_READ_RSSI);
  expect(evt!.status).toBe(0);
  expect(new DataView(evt!.params.buffer, evt!.params.byteOffset).getInt8(2)).toBe(-4);
});

test("parseCommandComplete ignores other packets", () => {
  expect(parseCommandComplete(new Uint8Array([0x04, 0x0f, 0x04, 0, 1, 5, 0x14]))).toBeNull();
  expect(parseCommandComplete(new Uint8Array([0x02, 0x0e, 0x04]))).toBeNull();
});

test("afhChannels expands the bitmap (live capture)", () => {
  // Captured from a real link: ch 0 and ch 60-78 in use, 20 total.
  const map = new Uint8Array([0x01, 0, 0, 0, 0, 0, 0, 0xf0, 0xff, 0x7f]);
  const ch = afhChannels(map);
  expect(ch).toHaveLength(79);
  expect(ch[0]).toBe(true);
  expect(ch[1]).toBe(false);
  expect(ch[59]).toBe(false);
  expect(ch[60]).toBe(true);
  expect(ch[78]).toBe(true);
  expect(ch.filter(Boolean)).toHaveLength(20);
});

test("parseConnectedDevices parses bluetoothctl output", () => {
  const out = "Device 38:18:4C:11:22:33 WH-1000XM4\nDevice AA:BB:CC:DD:EE:FF My Speaker 2\n";
  expect(parseConnectedDevices(out)).toEqual([
    { mac: "38:18:4C:11:22:33", name: "WH-1000XM4" },
    { mac: "AA:BB:CC:DD:EE:FF", name: "My Speaker 2" },
  ]);
  expect(parseConnectedDevices("")).toEqual([]);
});

test("parseBattery reads bluetoothctl percentage", () => {
  expect(parseBattery("\tBattery Percentage: 0x64 (100)\n")).toBe(100);
  expect(parseBattery("\tPaired: yes\n")).toBeNull();
});

test("findCodec picks the node with a codec for the right device", () => {
  const dump = [
    { info: { props: { "api.bluez5.address": "2C:27:9E:72:3E:B4", "media.class": "Audio/Device" } } },
    {
      info: {
        props: {
          "api.bluez5.address": "2C:27:9E:72:3E:B4",
          "media.class": "Audio/Sink",
          "api.bluez5.codec": "sbc_xq",
          "api.bluez5.profile": "a2dp-sink",
        },
      },
    },
  ];
  expect(findCodec(dump, "2C:27:9E:72:3E:B4")).toEqual({ codec: "sbc_xq", profile: "a2dp-sink" });
  expect(findCodec(dump, "00:00:00:00:00:00")).toBeNull();
  expect(findCodec("not json array", "x")).toBeNull();
});

test("codec and profile names are prettified", () => {
  expect(prettyCodec("sbc_xq")).toBe("SBC-XQ");
  expect(prettyCodec("ldac")).toBe("LDAC");
  expect(prettyCodec("unknown_thing")).toBe("UNKNOWN_THING");
  expect(prettyProfile("a2dp-sink")).toBe("A2DP");
  expect(prettyProfile("headset-head-unit")).toBe("HFP");
});

const noZone = (): Zone => ({ cap: "", body: "" });

test("renderChart fills columns bottom-up and marks gaps", () => {
  const rows = renderChart([255, 128, null], { width: 3, height: 4, min: 128, max: 255, zoneFor: noZone });
  expect(rows).toHaveLength(4);
  for (const row of rows) expect(visWidth(row)).toBe(3);
  const bottom = rows[3]!.replace(/\x1b\[[0-9;]*m/g, "");
  expect(bottom).toBe("█▁·"); // max = full block, min = one eighth, gap = dot
  const top = rows[0]!.replace(/\x1b\[[0-9;]*m/g, "");
  expect(top).toBe("█  "); // only the max value reaches the top row
});

test("renderChart colors the column cap bright and the fill dim", () => {
  const rows = renderChart([100], { width: 1, height: 2, min: 0, max: 100, zoneFor: () => ({ cap: "C", body: "B" }) });
  expect(rows[0]).toContain("C█"); // top of the column wears the cap color
  expect(rows[1]).toContain("B█"); // fill below wears the body color
});

test("renderChart draws a faint threshold line across empty cells", () => {
  const rows = renderChart([null, 0], { width: 2, height: 4, min: 0, max: 100, zoneFor: noZone, threshold: 50 });
  const plain = rows.map((r) => r.replace(/\x1b\[[0-9;]*m/g, ""));
  expect(plain[1]).toBe("╌╌"); // threshold row marked in both the gap and above the low column
  expect(plain[3]).toBe("·▁"); // baseline unaffected
});

test("lr lays out fixed-width lines despite ANSI codes", () => {
  const line = lr("\x1b[1mleft\x1b[0m", "\x1b[38;5;44mright\x1b[0m", 20);
  expect(visWidth(line)).toBe(20);
});

test("renderFrame produces an aligned box", () => {
  const state: UiState = {
    name: "Focal Bathys",
    mac: "2C:27:9E:72:3E:B4",
    devId: 0,
    handle: 256,
    codec: "SBC-XQ",
    profile: "A2DP",
    battery: 100,
    txPower: 8,
    afh: { mode: 1, channels: Array.from({ length: 79 }, (_, i) => i % 2 === 0) },
    rssi: [0, -3, -7, null, 0],
    lq: [255, 250, 200, null, 255],
    dips: 1,
    samples: 5,
    startedAt: Date.now() - 5000,
    intervalMs: 1000,
  };
  const frame = renderFrame(state, 100, 30);
  const lines = frame
    .split("\n")
    .map((l) => l.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, ""))
    .filter((l) => l.trim() !== "");
  const widths = new Set(lines.map((l) => visWidth(l.trimEnd())));
  expect(widths.size).toBe(1); // every box line same width => borders align
  expect(lines[0]).toContain("blqm");
  expect(frame).toContain("SBC-XQ");
  expect(frame).toContain("Focal Bathys");
  expect(lines.length).toBeLessThanOrEqual(30);

  // Short terminal: charts shrink, box still aligned and fits.
  const small = renderFrame(state, 100, 22);
  const smallLines = small
    .split("\n")
    .map((l) => l.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, ""))
    .filter((l) => l.trim() !== "");
  expect(smallLines.length).toBeLessThanOrEqual(22);
  expect(new Set(smallLines.map((l) => visWidth(l.trimEnd()))).size).toBe(1);
});
