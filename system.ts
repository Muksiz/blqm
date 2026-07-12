// Device discovery and metadata from bluetoothctl (BlueZ) and pw-dump (PipeWire).

export interface BtDevice {
  mac: string;
  name: string;
}

/** Parse `bluetoothctl devices Connected` output. */
export function parseConnectedDevices(output: string): BtDevice[] {
  const devices: BtDevice[] = [];
  for (const line of output.split("\n")) {
    const m = line.match(/^Device ((?:[0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}) (.+)$/);
    if (m) devices.push({ mac: m[1]!, name: m[2]! });
  }
  return devices;
}

export async function connectedDevices(): Promise<BtDevice[]> {
  const out = await Bun.$`bluetoothctl devices Connected`.nothrow().text();
  return parseConnectedDevices(out);
}

/** Parse "Battery Percentage: 0x64 (100)" from `bluetoothctl info`. */
export function parseBattery(info: string): number | null {
  const m = info.match(/Battery Percentage:.*\((\d+)\)/);
  return m ? Number(m[1]) : null;
}

export async function battery(mac: string): Promise<number | null> {
  const out = await Bun.$`bluetoothctl info ${mac}`.nothrow().text();
  return parseBattery(out);
}

export interface CodecInfo {
  codec: string;
  profile: string | null;
}

/** Find the active A2DP codec for a device in parsed `pw-dump` output. */
export function findCodec(dump: unknown, mac: string): CodecInfo | null {
  if (!Array.isArray(dump)) return null;
  for (const obj of dump) {
    const props = (obj as { info?: { props?: Record<string, unknown> } })?.info?.props;
    if (!props || props["api.bluez5.address"] !== mac) continue;
    const codec = props["api.bluez5.codec"];
    if (typeof codec === "string") {
      const profile = props["api.bluez5.profile"];
      return { codec, profile: typeof profile === "string" ? profile : null };
    }
  }
  return null;
}

export async function codecInfo(mac: string): Promise<CodecInfo | null> {
  try {
    const out = await Bun.$`pw-dump`.nothrow().quiet().text();
    return findCodec(JSON.parse(out), mac);
  } catch {
    return null;
  }
}

const CODEC_NAMES: Record<string, string> = {
  sbc: "SBC",
  sbc_xq: "SBC-XQ",
  aac: "AAC",
  ldac: "LDAC",
  aptx: "aptX",
  aptx_hd: "aptX HD",
  aptx_ll: "aptX-LL",
  faststream: "FastStream",
  lc3: "LC3",
  msbc: "mSBC",
  cvsd: "CVSD",
};

export function prettyCodec(codec: string): string {
  return CODEC_NAMES[codec] ?? codec.toUpperCase();
}

export function prettyProfile(profile: string): string {
  if (profile.startsWith("a2dp")) return "A2DP";
  if (/headset|hfp|hsp/.test(profile)) return "HFP";
  return profile;
}
