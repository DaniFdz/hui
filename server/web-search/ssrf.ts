/**
 * The guard on what HUI will fetch: `http(s)` only, a public host name or address only, and every address a name
 * resolves to checked before any socket is opened. It owns the target rule and nothing else — how a request is made,
 * timed and read belongs to `http.ts`, what a page says to `readable.ts`, and which of a name's addresses is used is
 * only ever asked here, so a redirect cannot answer publicly once and privately the next time.
 *
 * Every refusal is an `SsrfError` in HUI's own words, naming the host and HUI's reason. No text a target sent ever
 * reaches a message, and nothing here contacts the network except the one `dns.lookup` `vetUrl` makes.
 */
import { lookup as resolve } from "node:dns/promises";
import { isIPv4, isIPv6 } from "node:net";

/** One address a name answered with: the shape `dns.lookup({ all: true })` gives, so a test can stand in for it. */
export type AddressAnswer = { address: string; family: number };
/** How a name is resolved. Injectable so a test vets names without asking DNS. */
export type AddressResolver = (host: string) => Promise<readonly AddressAnswer[]>;

/** A target HUI will not fetch, for a reason HUI can name. */
export class SsrfError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SsrfError";
  }
}

/** The leading `bits` of an address, which is how every refusal range is written. */
type Prefix = { readonly octets: readonly number[]; readonly bits: number };
type Refusal = Prefix & { readonly why: string };

/**
 * The IPv4 ranges HUI refuses, each with HUI's reason and the range it came from. The table is data so a review can
 * read it against RFC 6890: loopback, private, carrier-grade NAT, link-local (which holds the cloud metadata
 * endpoint), documentation, benchmark, multicast, reserved and broadcast.
 */
const IPV4_REFUSED: readonly Refusal[] = [
  { octets: [0, 0, 0, 0], bits: 8, why: "it is this host" }, // 0.0.0.0/8 "this network"
  { octets: [10, 0, 0, 0], bits: 8, why: "it is on a private network" }, // 10.0.0.0/8
  { octets: [100, 64, 0, 0], bits: 10, why: "it is in a carrier's shared address space" }, // 100.64.0.0/10
  { octets: [127, 0, 0, 0], bits: 8, why: "it is this machine's loopback address" }, // 127.0.0.0/8
  // 169.254.0.0/16 is link-local, and 169.254.169.254 is the metadata endpoint of every cloud HUI runs on.
  { octets: [169, 254, 0, 0], bits: 16, why: "it is a link-local address, where cloud metadata endpoints live" },
  { octets: [172, 16, 0, 0], bits: 12, why: "it is on a private network" }, // 172.16.0.0/12
  { octets: [192, 0, 0, 0], bits: 24, why: "it is an IETF protocol assignment" }, // 192.0.0.0/24
  { octets: [192, 0, 2, 0], bits: 24, why: "it is a documentation address" }, // 192.0.2.0/24 TEST-NET-1
  { octets: [192, 88, 99, 0], bits: 24, why: "it is the 6to4 relay anycast address" }, // 192.88.99.0/24
  { octets: [192, 168, 0, 0], bits: 16, why: "it is on a private network" }, // 192.168.0.0/16
  { octets: [198, 18, 0, 0], bits: 15, why: "it is a benchmark network" }, // 198.18.0.0/15
  { octets: [198, 51, 100, 0], bits: 24, why: "it is a documentation address" }, // 198.51.100.0/24 TEST-NET-2
  { octets: [203, 0, 113, 0], bits: 24, why: "it is a documentation address" }, // 203.0.113.0/24 TEST-NET-3
  { octets: [224, 0, 0, 0], bits: 4, why: "it is a multicast group" }, // 224.0.0.0/4
  { octets: [240, 0, 0, 0], bits: 4, why: "it is a reserved address" }, // 240.0.0.0/4
  { octets: [255, 255, 255, 255], bits: 32, why: "it is the broadcast address" }, // 255.255.255.255/32
];

/**
 * The IPv6 ranges HUI refuses for what they are, without an IPv4 address to check inside them. The ones that carry an
 * IPv4 address in their last four bytes are the prefixes below this table, checked as the IPv4 address they reach; the
 * local-use NAT64 prefix is refused whole here instead, because its IPv4 address does not sit in those bytes and it never
 * names a public page's address.
 */
const IPV6_REFUSED: readonly Refusal[] = [
  { octets: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], bits: 128, why: "it is the unspecified address" }, // ::
  { octets: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1], bits: 128, why: "it is this machine's loopback address" }, // ::1
  { octets: [0, 0x64, 0xff, 0x9b, 0x00, 0x01, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], bits: 48, why: "it is a local-use NAT64 prefix, which only names an IPv4 target inside its own network" }, // 64:ff9b:1::/48
  { octets: [0x01, 0x00, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], bits: 64, why: "it is a discard-only address" }, // 100::/64
  { octets: [0x20, 0x01, 0x0d, 0xb8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], bits: 32, why: "it is a documentation address" }, // 2001:db8::/32
  { octets: [0x20, 0x01, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], bits: 32, why: "it is a Teredo tunnel address" }, // 2001::/32
  { octets: [0xfc, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], bits: 7, why: "it is on a private network" }, // fc00::/7
  { octets: [0xfe, 0x80, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], bits: 10, why: "it is a link-local address" }, // fe80::/10
  { octets: [0xfe, 0xc0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], bits: 10, why: "it is a deprecated site-local address" }, // fec0::/10
  { octets: [0xff, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], bits: 8, why: "it is a multicast group" }, // ff00::/8
];

/** `::ffff:0:0/96`: an IPv4 address written in IPv6 form, in its last four bytes. */
const IPV4_MAPPED: Prefix = { octets: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff, 0, 0, 0, 0], bits: 96 };
/** `::/96`: the deprecated IPv4-compatible form, whose last four bytes are the IPv4 address it reaches. */
const IPV4_COMPATIBLE: Prefix = { octets: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], bits: 96 };
/** `::ffff:0:0:0/96`: the IPv4-translatable prefix of RFC 6052, whose last four bytes are the IPv4 address. */
const IPV4_TRANSLATABLE: Prefix = { octets: [0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff, 0, 0, 0, 0, 0, 0], bits: 96 };
/** `64:ff9b::/96`: the NAT64 well-known prefix, whose last four bytes are the IPv4 address HUI would reach. */
const NAT64_WELL_KNOWN: Prefix = { octets: [0, 0x64, 0xff, 0x9b, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], bits: 96 };
/** `2002::/16`: 6to4, whose bytes 2 to 5 are the IPv4 address the tunnel reaches. */
const SIX_TO_FOUR: Prefix = { octets: [0x20, 0x02, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], bits: 16 };

/** The name suffixes that only resolve inside this machine or the network it sits on, with HUI's reason for each. */
const LOCAL_SUFFIXES: readonly { suffix: string; why: string }[] = [
  { suffix: "localhost", why: "it is this machine's own name" },
  { suffix: "local", why: "a .local name is answered by this network, never the internet" },
  { suffix: "internal", why: "a .internal name is answered inside a private network" },
  { suffix: "home.arpa", why: "a .home.arpa name is answered by a home network" },
];

/** The bytes of a dotted-quad address, or `undefined` when it is not one. */
function ipv4Bytes(address: string): readonly number[] | undefined {
  if (!isIPv4(address)) return undefined;
  return address.split(".").map((part) => Number.parseInt(part, 10));
}

/** The 16-bit groups of one side of an `::` split; an embedded IPv4 tail stands for its last two groups. */
function groupsOf(text: string): number[] | undefined {
  const parts = text.split(":");
  const groups: number[] = [];
  for (const [index, part] of parts.entries()) {
    if (index === parts.length - 1 && part.includes(".")) {
      const bytes = ipv4Bytes(part);
      if (bytes === undefined) return undefined;
      groups.push(((bytes[0]! << 8) | bytes[1]!), ((bytes[2]! << 8) | bytes[3]!));
      continue;
    }
    if (!/^[0-9a-f]{1,4}$/iu.test(part)) return undefined;
    groups.push(Number.parseInt(part, 16));
  }
  return groups;
}

/** The 16 bytes of an IPv6 address, or `undefined` when it is not one. */
function ipv6Bytes(address: string): readonly number[] | undefined {
  if (!isIPv6(address)) return undefined;
  // A zone id (`fe80::1%eth0`) names an interface on this machine, not part of the address.
  const zone = address.indexOf("%");
  const text = zone === -1 ? address : address.slice(0, zone);
  const halves = text.split("::");
  if (halves.length > 2) return undefined;
  const left = halves[0] === "" ? [] : groupsOf(halves[0]!);
  const right = halves.length === 2 ? (halves[1] === "" ? [] : groupsOf(halves[1]!)) : [];
  if (left === undefined || right === undefined) return undefined;
  const zeroes = halves.length === 2 ? 8 - left.length - right.length : 0;
  if (zeroes < 0) return undefined;
  const groups = [...left, ...Array<number>(zeroes).fill(0), ...right];
  if (groups.length !== 8) return undefined;
  return groups.flatMap((group) => [(group >> 8) & 0xff, group & 0xff]);
}

/** Whether an address' first `range.bits` bits are the range's: a prefix length need not be a whole byte. */
function within(address: readonly number[], range: Prefix): boolean {
  let bits = range.bits;
  for (let index = 0; bits > 0; index++) {
    const fixed = Math.min(8, bits);
    const mask = (0xff << (8 - fixed)) & 0xff;
    if (((address[index] ?? 0) & mask) !== (range.octets[index]! & mask)) return false;
    bits -= fixed;
  }
  return true;
}

/** HUI's reason for refusing an IPv4 address, or `undefined` when it is one HUI may fetch. */
function ipv4Refusal(bytes: readonly number[]): string | undefined {
  return IPV4_REFUSED.find((range) => within(bytes, range))?.why;
}

/** HUI's reason for refusing an address, or `undefined` when it is one HUI may fetch. */
function refusal(address: string): string | undefined {
  const v4 = ipv4Bytes(address);
  if (v4 !== undefined) return ipv4Refusal(v4);
  const v6 = ipv6Bytes(address);
  if (v6 === undefined) return undefined;
  // A range refused for what it is comes first, so `::` and `::1` keep their own reasons rather than the IPv4 address
  // their last four bytes happen to spell.
  const named = IPV6_REFUSED.find((range) => within(v6, range))?.why;
  if (named !== undefined) return named;
  // An IPv4 address wearing an IPv6 form is the same target as the address it stands for, so it is checked as one.
  const wrapsIpv4 =
    within(v6, IPV4_MAPPED) ||
    within(v6, IPV4_COMPATIBLE) ||
    within(v6, IPV4_TRANSLATABLE) ||
    within(v6, NAT64_WELL_KNOWN);
  if (wrapsIpv4) return ipv4Refusal(v6.slice(12));
  if (within(v6, SIX_TO_FOUR)) return ipv4Refusal(v6.slice(2, 6));
  return undefined;
}

/**
 * Whether HUI refuses to connect to this literal address. Anything that is not an address is not this rule's to
 * refuse, so a name is answered `false` here and checked by `assertFetchableUrl` instead.
 */
export function isBlockedAddress(address: string): boolean {
  return refusal(address) !== undefined;
}

/**
 * A refusal in HUI's words: the host, quoted so an IPv6 address ending in `::` does not run into the sentence's colon,
 * and why HUI will not ask it for a page.
 */
function refuse(host: string, why: string): SsrfError {
  return new SsrfError(`HUI will not fetch "${host}": ${why}.`);
}

/** The name or literal a URL points at, without the brackets an IPv6 host wears and without a root dot. */
function fetchHost(url: URL): string {
  const host = url.hostname.toLowerCase();
  if (host.startsWith("[") && host.endsWith("]")) return host.slice(1, -1);
  // `example.com.` and `localhost.` are the root-anchored spellings of the same name, and the parser keeps the dot.
  return host.replace(/\.+$/u, "");
}

/**
 * Whether HUI may ask this URL for a page, from its scheme and its host alone: no DNS is done here, so this refuses a
 * target by name (loopback, a bare machine name, a local suffix) but cannot see what a public name resolves to —
 * that is `vetUrl`. Throws `SsrfError` naming the host and HUI's reason, and returns the parsed URL when it passes.
 */
export function assertFetchableUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new SsrfError("HUI needs a full web address to fetch, such as https://example.com/article.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new SsrfError(`HUI fetches http and https pages only, never ${url.protocol.replace(/:$/u, "")}.`);
  }
  const host = fetchHost(url);
  if (host === "") throw new SsrfError("HUI needs a host to fetch a page from.");
  const blocked = refusal(host);
  if (blocked !== undefined) throw refuse(host, blocked);
  // A name with no dot is resolved by this machine's own resolver before any public one: localhost, metadata, a bare
  // machine name on the network HUI runs in.
  if (!host.includes(".") && !isIPv6(host)) throw refuse(host, "it is a bare name this machine or its network answers");
  for (const { suffix, why } of LOCAL_SUFFIXES) {
    if (host === suffix || host.endsWith(`.${suffix}`)) throw refuse(host, why);
  }
  return url;
}

/**
 * The one way HUI decides an address is safe to connect to: the URL's own checks, then every address the name
 * answers with, then the first address that passed, so the caller can pin the socket to exactly what was checked.
 * A name that answers one public and one private address is refused, because the second answer is reachable. A DNS
 * failure is a refusal too: a name HUI cannot resolve has no page behind it.
 */
export async function vetUrl(
  raw: string,
  lookup: AddressResolver = async (host) => await resolve(host, { all: true, verbatim: true }),
): Promise<{ url: URL; address: string; family: 4 | 6 }> {
  const url = assertFetchableUrl(raw);
  const host = fetchHost(url);
  let answers: readonly AddressAnswer[];
  try {
    answers = await lookup(host);
  } catch {
    throw new SsrfError(`HUI could not resolve ${host}, so there is no page to read.`);
  }
  const first = answers[0];
  if (first === undefined) throw new SsrfError(`HUI could not resolve ${host}, so there is no page to read.`);
  for (const answer of answers) {
    // Only a literal address can be pinned to a socket; an answer that is not one is not a page HUI can reach.
    if (!isIPv4(answer.address) && !isIPv6(answer.address)) {
      throw new SsrfError(`HUI could not resolve ${host}: its resolver answered something that is not an address.`);
    }
    const why = refusal(answer.address);
    if (why !== undefined) throw refuse(host, `it resolves to ${answer.address}, and ${why}`);
  }
  return { url, address: first.address, family: answerFamily(first) };
}

/** The family to pin from an answer: the address itself decides, and the answer's own claim is the fallback. */
function answerFamily(answer: AddressAnswer): 4 | 6 {
  if (isIPv6(answer.address)) return 6;
  if (isIPv4(answer.address)) return 4;
  return answer.family === 6 ? 6 : 4;
}
