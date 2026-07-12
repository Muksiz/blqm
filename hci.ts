// Raw HCI socket access via libc. The kernel permits unprivileged raw HCI
// sockets to send OGF_STATUS_PARAM commands Read Link Quality (0x1403) and
// Read RSSI (0x1405) and to receive Command Complete events, so no root is
// required (see hci_sec_filter in net/bluetooth/hci_sock.c).
import { dlopen, FFIType, ptr } from "bun:ffi";

const AF_BLUETOOTH = 31;
const SOCK_RAW = 3;
const SOCK_CLOEXEC = 0x80000;
const BTPROTO_HCI = 1;
const SOL_HCI = 0;
const HCI_FILTER = 2;
const HCIGETCONNINFO = 0x800448d5n; // _IOR('H', 213, int)
const ACL_LINK = 1;

const HCI_COMMAND_PKT = 0x01;
const HCI_EVENT_PKT = 0x04;
const EVT_CMD_COMPLETE = 0x0e;
const EVT_CMD_STATUS = 0x0f;

export const OP_READ_LINK_QUALITY = 0x1403;
export const OP_READ_RSSI = 0x1405;
export const OP_READ_AFH_MAP = 0x1406;
export const OP_READ_TX_POWER = 0x0c2d;

const POLLIN = 1;

const libc = dlopen("libc.so.6", {
  socket: { args: [FFIType.i32, FFIType.i32, FFIType.i32], returns: FFIType.i32 },
  bind: { args: [FFIType.i32, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
  setsockopt: {
    args: [FFIType.i32, FFIType.i32, FFIType.i32, FFIType.ptr, FFIType.u32],
    returns: FFIType.i32,
  },
  ioctl: { args: [FFIType.i32, FFIType.u64, FFIType.ptr], returns: FFIType.i32 },
  write: { args: [FFIType.i32, FFIType.ptr, FFIType.u64], returns: FFIType.i64 },
  read: { args: [FFIType.i32, FFIType.ptr, FFIType.u64], returns: FFIType.i64 },
  poll: { args: [FFIType.ptr, FFIType.u64, FFIType.i32], returns: FFIType.i32 },
  close: { args: [FFIType.i32], returns: FFIType.i32 },
});

/** "AA:BB:CC:DD:EE:FF" -> bdaddr_t (6 bytes, least-significant byte first). */
export function macToBdaddr(mac: string): Uint8Array {
  const parts = mac.split(":");
  if (parts.length !== 6 || parts.some((p) => !/^[0-9a-fA-F]{2}$/.test(p))) {
    throw new Error(`invalid Bluetooth address: ${mac}`);
  }
  return new Uint8Array(parts.map((p) => parseInt(p, 16)).reverse());
}

/** Expand a 10-byte AFH channel map into 79 per-channel booleans (bit i = channel i). */
export function afhChannels(map: Uint8Array): boolean[] {
  const channels: boolean[] = [];
  for (let i = 0; i < 79; i++) channels.push(((map[i >> 3]! >> (i & 7)) & 1) === 1);
  return channels;
}

export interface AfhMap {
  /** 0 = AFH disabled, 1 = enabled. */
  mode: number;
  channels: boolean[];
}

export interface CommandComplete {
  opcode: number;
  status: number;
  /** Event parameters after the status byte. */
  params: Uint8Array;
}

/** Parse an HCI Command Complete event packet, or null if it is not one. */
export function parseCommandComplete(pkt: Uint8Array): CommandComplete | null {
  // [pkt_type, event, plen, num_hci_cmd_pkts, opcode_lo, opcode_hi, status, ...]
  if (pkt.length < 7 || pkt[0] !== HCI_EVENT_PKT || pkt[1] !== EVT_CMD_COMPLETE) return null;
  const plen = pkt[2]!;
  if (pkt.length < 3 + plen || plen < 4) return null;
  return {
    opcode: pkt[4]! | (pkt[5]! << 8),
    status: pkt[6]!,
    params: pkt.subarray(7, 3 + plen),
  };
}

export class HciSocket {
  private fd: number;

  constructor(public devId = 0) {
    const fd = libc.symbols.socket(AF_BLUETOOTH, SOCK_RAW | SOCK_CLOEXEC, BTPROTO_HCI);
    if (fd < 0) throw new Error("cannot open HCI socket (is Bluetooth available?)");
    this.fd = fd;

    // struct sockaddr_hci { u16 family; u16 dev; u16 channel(RAW=0) }
    const sa = new Uint8Array(6);
    const dv = new DataView(sa.buffer);
    dv.setUint16(0, AF_BLUETOOTH, true);
    dv.setUint16(2, devId, true);
    if (libc.symbols.bind(fd, ptr(sa), sa.length) < 0) {
      this.close();
      throw new Error(`cannot bind to hci${devId} (does the adapter exist?)`);
    }

    // struct hci_ufilter { u32 type_mask; u32 event_mask[2]; u16 opcode; }
    // Accept event packets: Command Complete and Command Status.
    const filter = new Uint8Array(16);
    const fv = new DataView(filter.buffer);
    fv.setUint32(0, 1 << HCI_EVENT_PKT, true);
    fv.setUint32(4, (1 << EVT_CMD_COMPLETE) | (1 << EVT_CMD_STATUS), true);
    if (libc.symbols.setsockopt(fd, SOL_HCI, HCI_FILTER, ptr(filter), filter.length) < 0) {
      this.close();
      throw new Error("cannot set HCI event filter");
    }
  }

  /** ACL connection handle for a connected device, or null if not connected. */
  connHandle(mac: string): number | null {
    // struct hci_conn_info_req { bdaddr_t(6); u8 type; pad; struct hci_conn_info { u16 handle; ... } }
    const req = new Uint8Array(24);
    req.set(macToBdaddr(mac), 0);
    req[6] = ACL_LINK;
    if (libc.symbols.ioctl(this.fd, HCIGETCONNINFO, ptr(req)) < 0) return null;
    return new DataView(req.buffer).getUint16(8, true);
  }

  private sendCommand(opcode: number, params: Uint8Array): void {
    const pkt = new Uint8Array(4 + params.length);
    pkt[0] = HCI_COMMAND_PKT;
    pkt[1] = opcode & 0xff;
    pkt[2] = opcode >> 8;
    pkt[3] = params.length;
    pkt.set(params, 4);
    if (libc.symbols.write(this.fd, ptr(pkt), pkt.length) !== BigInt(pkt.length)) {
      throw new Error(`HCI command 0x${opcode.toString(16)} write failed`);
    }
  }

  private readEvent(timeoutMs: number): Uint8Array | null {
    // struct pollfd { i32 fd; i16 events; i16 revents }
    const pfd = new Uint8Array(8);
    const pv = new DataView(pfd.buffer);
    pv.setInt32(0, this.fd, true);
    pv.setInt16(4, POLLIN, true);
    if (libc.symbols.poll(ptr(pfd), 1n, timeoutMs) <= 0) return null;
    const buf = new Uint8Array(260);
    const n = libc.symbols.read(this.fd, ptr(buf), BigInt(buf.length));
    if (n <= 0n) return null;
    return buf.subarray(0, Number(n));
  }

  /**
   * Send a status command taking a connection handle and return the reply
   * parameter bytes that follow the echoed handle, or null on timeout,
   * error status, or disconnect.
   */
  private queryHandle(
    opcode: number,
    handle: number,
    extra: Uint8Array = new Uint8Array(0),
    timeoutMs = 500,
  ): Uint8Array | null {
    const params = new Uint8Array(2 + extra.length);
    new DataView(params.buffer).setUint16(0, handle, true);
    params.set(extra, 2);
    this.sendCommand(opcode, params);
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) return null;
      const pkt = this.readEvent(remaining);
      if (!pkt) return null;
      const evt = parseCommandComplete(pkt);
      if (!evt || evt.opcode !== opcode) continue; // stale/unrelated event
      if (evt.status !== 0 || evt.params.length < 3) return null;
      return evt.params.subarray(2); // skip echoed handle
    }
  }

  /** RSSI in dB relative to the golden receive range (0 = inside it). */
  readRssi(handle: number): number | null {
    const p = this.queryHandle(OP_READ_RSSI, handle);
    if (!p) return null;
    return new DataView(p.buffer, p.byteOffset).getInt8(0);
  }

  /** Link quality 0-255 (higher is better). */
  readLinkQuality(handle: number): number | null {
    const p = this.queryHandle(OP_READ_LINK_QUALITY, handle);
    return p ? p[0]! : null;
  }

  /** Current transmit power level in dBm. */
  readTxPower(handle: number): number | null {
    const p = this.queryHandle(OP_READ_TX_POWER, handle, new Uint8Array([0]));
    if (!p) return null;
    return new DataView(p.buffer, p.byteOffset).getInt8(0);
  }

  /** AFH channel map: which of the 79 BR/EDR channels the link hops on. */
  readAfhMap(handle: number): AfhMap | null {
    const p = this.queryHandle(OP_READ_AFH_MAP, handle);
    if (!p || p.length < 11) return null;
    return { mode: p[0]!, channels: afhChannels(p.subarray(1, 11)) };
  }

  close(): void {
    if (this.fd >= 0) libc.symbols.close(this.fd);
    this.fd = -1;
  }
}
