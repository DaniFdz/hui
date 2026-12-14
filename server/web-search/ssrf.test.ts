import assert from "node:assert/strict";
import { test } from "vitest";
import { assertFetchableUrl, isBlockedAddress, SsrfError, vetUrl, type AddressAnswer } from "./ssrf.ts";

/** Every range HUI refuses, with an address inside it and one just outside it. */
const RANGES: readonly { range: string; inside: readonly string[]; outside: readonly string[] }[] = [
  { range: "0.0.0.0/8", inside: ["0.0.0.0", "0.255.255.255"], outside: ["1.0.0.0"] },
  { range: "10.0.0.0/8", inside: ["10.0.0.5", "10.255.255.255"], outside: ["11.0.0.1"] },
  { range: "100.64.0.0/10", inside: ["100.64.0.1", "100.127.255.255"], outside: ["100.63.255.255", "100.128.0.1"] },
  { range: "127.0.0.0/8", inside: ["127.0.0.1", "127.255.255.254"], outside: ["128.0.0.1"] },
  { range: "169.254.0.0/16", inside: ["169.254.0.1", "169.254.169.254"], outside: ["169.255.0.1"] },
  { range: "172.16.0.0/12", inside: ["172.16.0.1", "172.31.255.255"], outside: ["172.15.255.255", "172.32.0.1"] },
  { range: "192.0.0.0/24", inside: ["192.0.0.1"], outside: ["192.0.1.1"] },
  { range: "192.0.2.0/24", inside: ["192.0.2.7"], outside: ["192.0.3.1"] },
  { range: "192.88.99.0/24", inside: ["192.88.99.1"], outside: ["192.88.98.1"] },
  { range: "192.168.0.0/16", inside: ["192.168.1.1"], outside: ["192.169.0.1"] },
  { range: "198.18.0.0/15", inside: ["198.18.0.1", "198.19.255.255"], outside: ["198.17.255.255", "198.20.0.1"] },
  { range: "198.51.100.0/24", inside: ["198.51.100.1"], outside: ["198.51.101.1"] },
  { range: "203.0.113.0/24", inside: ["203.0.113.1"], outside: ["203.0.114.1"] },
  { range: "224.0.0.0/4", inside: ["224.0.0.1", "239.255.255.255"], outside: ["223.255.255.255"] },
  { range: "240.0.0.0/4", inside: ["240.0.0.1", "255.0.0.1"], outside: ["223.255.255.255"] },
  { range: "255.255.255.255/32", inside: ["255.255.255.255"], outside: ["8.8.8.8"] },
  { range: "::/128", inside: ["::"], outside: ["::8.8.8.8"] },
  { range: "::1/128", inside: ["::1", "0:0:0:0:0:0:0:1"], outside: ["::8.8.8.8"] },
  // The IPv4 forms whose last four bytes are the address HUI would reach: a private one inside is refused, a public one
  // inside is that public address.
  { range: "::/96", inside: ["::2", "::127.0.0.1", "::10.0.0.5", "::192.168.1.1"], outside: ["::8.8.8.8"] },
  { range: "::ffff:0:0:0/96", inside: ["::ffff:0:127.0.0.1", "::ffff:0:10.0.0.5"], outside: ["::ffff:0:8.8.8.8"] },
  // The local-use NAT64 prefix is refused whole: its IPv4 address is not in the last four bytes, and it only names a
  // target inside the network that runs it.
  { range: "64:ff9b:1::/48", inside: ["64:ff9b:1::1", "64:ff9b:1:7f00:0:100:808:808", "64:ff9b:1::8.8.8.8"], outside: ["64:ff9b:2::1", "64:ff9a:1::1"] },
  { range: "100::/64", inside: ["100::1", "100::ffff:ffff:ffff:ffff"], outside: ["101::1", "2001:100::1"] },
  { range: "2001:db8::/32", inside: ["2001:db8::1", "2001:db8:ffff:ffff:ffff:ffff:ffff:ffff"], outside: ["2001:db9::1"] },
  { range: "2001::/32", inside: ["2001::1", "2001:0:ffff:ffff:ffff:ffff:ffff:ffff"], outside: ["2001:1::1"] },
  { range: "fc00::/7", inside: ["fc00::1", "fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff"], outside: ["fb00::1", "fe00::1"] },
  { range: "fe80::/10", inside: ["fe80::1", "febf::1", "fe80::1%eth0"], outside: ["fe7f::1", "fe00::1"] },
  { range: "fec0::/10", inside: ["fec0::1", "feff:ffff:ffff:ffff:ffff:ffff:ffff:ffff"], outside: ["fe7f::1", "fe00::1"] },
  { range: "ff00::/8", inside: ["ff02::1"], outside: ["2001:4860::1", "fe00::1"] },
  // An IPv4 address wearing an IPv6 form is checked as the address it stands for.
  { range: "::ffff:0:0/96", inside: ["::ffff:127.0.0.1", "::ffff:10.0.0.5"], outside: ["::ffff:8.8.8.8"] },
  { range: "64:ff9b::/96", inside: ["64:ff9b::127.0.0.1", "64:ff9b::192.168.1.1"], outside: ["64:ff9b::8.8.8.8"] },
  { range: "2002::/16", inside: ["2002:7f00:1::", "2002:a9fe:a9fe::"], outside: ["2002:808:808::"] },
];

test("every refused range is refused, and the address just outside it is not", () => {
  for (const { range, inside, outside } of RANGES) {
    for (const address of inside) assert.equal(isBlockedAddress(address), true, `${address} is inside ${range}`);
    for (const address of outside) assert.equal(isBlockedAddress(address), false, `${address} is outside ${range}`);
  }
});

test("an IPv6 range is refused for what it is, and a form wrapping an IPv4 address for the address it wraps", () => {
  const refused: readonly { raw: string; host: string; why: RegExp }[] = [
    // The IPv4 forms whose last four bytes are the IPv4 address HUI would reach.
    { raw: "http://[::127.0.0.1]/", host: "::7f00:1", why: /loopback/u },
    { raw: "http://[::ffff:0:10.0.0.5]/", host: "::ffff:0:a00:5", why: /private network/u },
    // The local-use NAT64 prefix is refused for what it is, wherever its IPv4 address sits in it.
    { raw: "http://[64:ff9b:1::192.168.1.1]/", host: "64:ff9b:1::c0a8:101", why: /local-use NAT64/u },
    { raw: "http://[64:ff9b:1:7f00:0:100:808:808]/", host: "64:ff9b:1:7f00:0:100:808:808", why: /local-use NAT64/u },
    // The ranges with no IPv4 address to check inside them.
    { raw: "http://[100::1]/", host: "100::1", why: /discard/u },
    { raw: "http://[2001:db8::1]/", host: "2001:db8::1", why: /documentation/u },
    { raw: "http://[2001::1]/", host: "2001::1", why: /Teredo/u },
    { raw: "http://[fec0::1]/", host: "fec0::1", why: /site-local/u },
  ];
  for (const { raw, host, why } of refused) {
    assert.throws(
      () => assertFetchableUrl(raw),
      (error: unknown) => error instanceof SsrfError && error.message.includes(host) && why.test(error.message),
      raw,
    );
  }
  // A public address inside one of the wrapping forms is that public address, and is fetched.
  assert.equal(isBlockedAddress("::ffff:0:8.8.8.8"), false);
  assert.equal(isBlockedAddress("64:ff9b::8.8.8.8"), false);
  // A public IPv6 address is fetched, and the local-use NAT64 prefix does not swallow the global one it is beside.
  for (const address of ["2606:4700::1", "2a00:1450::1"]) assert.equal(isBlockedAddress(address), false, address);
  assert.equal(assertFetchableUrl("http://[2606:4700::1]/").hostname, "[2606:4700::1]");
  assert.equal(assertFetchableUrl("http://[2a00:1450::1]/").hostname, "[2a00:1450::1]");
});

test("the local-use NAT64 prefix is refused whole, and public IPv6 addresses beside it are fetched", () => {
  // Every address in 64:ff9b:1::/48 is refused, including this one whose IPv4 bytes sit in the /48 positions.
  const measured = "64:ff9b:1:7f00:0:100:808:808";
  assert.equal(isBlockedAddress(measured), true);
  assert.throws(
    () => assertFetchableUrl(`http://[${measured}]/`),
    (error: unknown) => error instanceof SsrfError && error.message.includes(measured) && /local-use NAT64/u.test(error.message),
  );

  for (const host of ["2606:4700::1", "2a00:1450::1"]) {
    assert.equal(isBlockedAddress(host), false, `${host} is a public address`);
    assert.equal(assertFetchableUrl(`http://[${host}]/`).hostname, `[${host}]`, `${host} is a page HUI may ask for`);
  }
});

test("a public address and a string that is not an address are not addresses HUI refuses", () => {
  for (const address of ["8.8.8.8", "1.1.1.1", "93.184.216.34", "2606:4700:4700::1111", "2001:4860:4860::8888", "2a00:1450:4001::200e"]) {
    assert.equal(isBlockedAddress(address), false, address);
  }
  // Not an address at all, so not this rule's to refuse: a name is refused by the host rules instead.
  for (const notAnAddress of ["", "example.com", "localhost", ":::", "1.2.3", "1.2.3.4.5"]) {
    assert.equal(isBlockedAddress(notAnAddress), false, notAnAddress);
  }
});

test("a URL HUI will not fetch is refused with the host and HUI's reason", () => {
  const refused: readonly { raw: string; host: string; why: RegExp }[] = [
    { raw: "http://127.0.0.1/", host: "127.0.0.1", why: /loopback/u },
    { raw: "http://localhost:8080/", host: "localhost", why: /bare name/u },
    { raw: "http://169.254.169.254/latest/meta-data/", host: "169.254.169.254", why: /metadata endpoint/u },
    { raw: "http://[::1]/", host: "::1", why: /loopback/u },
    { raw: "http://10.0.0.5/", host: "10.0.0.5", why: /private network/u },
    { raw: "http://192.168.1.1/", host: "192.168.1.1", why: /private network/u },
    { raw: "http://172.20.0.1/", host: "172.20.0.1", why: /private network/u },
    { raw: "http://[fe80::1]/", host: "fe80::1", why: /link-local/u },
    { raw: "http://[::ffff:127.0.0.1]/", host: "::ffff:7f00:1", why: /loopback/u },
    { raw: "http://metadata/", host: "metadata", why: /bare name/u },
    { raw: "http://foo.internal/", host: "foo.internal", why: /private network/u },
    { raw: "http://home.arpa/", host: "home.arpa", why: /home network/u },
    { raw: "http://printer.local/", host: "printer.local", why: /this network/u },
    // The root-anchored spellings are the same names, and the parser keeps the dot.
    { raw: "http://localhost./", host: "localhost", why: /bare name/u },
    { raw: "http://foo.internal./", host: "foo.internal", why: /private network/u },
    // A number is an address however it is written, and the URL parser normalises each of these to 127.0.0.1.
    { raw: "http://2130706433/", host: "127.0.0.1", why: /loopback/u },
    { raw: "http://0x7f.1/", host: "127.0.0.1", why: /loopback/u },
  ];
  for (const { raw, host, why } of refused) {
    assert.throws(
      () => assertFetchableUrl(raw),
      (error: unknown) => error instanceof SsrfError && error.message.includes(host) && why.test(error.message),
      raw,
    );
  }
  // The host is quoted, so an IPv6 address that ends in `::` does not run into the sentence's colon.
  assert.throws(
    () => assertFetchableUrl("http://[2002:7f00:1::]/"),
    (error: unknown) => error instanceof SsrfError && error.message === `HUI will not fetch "2002:7f00:1::": it is this machine's loopback address.`,
  );
});

test("only http and https are fetched, and a string that is not an address is refused", () => {
  for (const [raw, scheme] of [["file:///etc/passwd", "file"], ["ftp://example.com/", "ftp"], ["gopher://x/", "gopher"]] as const) {
    assert.throws(
      () => assertFetchableUrl(raw),
      (error: unknown) => error instanceof SsrfError && error.message === `HUI fetches http and https pages only, never ${scheme}.`,
      raw,
    );
  }
  assert.throws(() => assertFetchableUrl("metadata"), (error: unknown) => error instanceof SsrfError && /full web address/u.test(error.message));
  assert.throws(() => assertFetchableUrl(""), SsrfError);
});

test("a page the agent named passes both rules, and keeps its path and query", () => {
  const url = assertFetchableUrl("https://example.com/a/b?c=1#d");
  assert.equal(url.href, "https://example.com/a/b?c=1#d");
  assert.equal(assertFetchableUrl("http://203.0.114.1/").hostname, "203.0.114.1", "a public literal needs no name");
});

test("vetUrl refuses a private target before it resolves anything, so a name is never asked", async () => {
  const never = async (): Promise<AddressAnswer[]> => {
    throw new Error("the guard never resolves a target it already refuses");
  };
  for (const raw of ["http://127.0.0.1/", "http://localhost:8080/", "http://169.254.169.254/latest/meta-data/", "file:///etc/passwd"]) {
    await assert.rejects(vetUrl(raw, never), SsrfError, raw);
  }
});

test("vetUrl answers with the address it checked, and every answer has to pass", async () => {
  const asked: string[] = [];
  const vetted = await vetUrl("https://example.com/a", async (host) => {
    asked.push(host);
    return [{ address: "93.184.216.34", family: 4 }];
  });
  assert.deepEqual(asked, ["example.com"]);
  assert.equal(vetted.address, "93.184.216.34");
  assert.equal(vetted.family, 4);
  assert.equal(vetted.url.pathname, "/a");

  const v6 = await vetUrl("https://example.com/a", async () => [{ address: "2606:4700:4700::1111", family: 6 }]);
  assert.equal(v6.family, 6);

  // One public answer and one private one is a name that can reach a private network, so it is not fetchable at all.
  await assert.rejects(
    vetUrl("https://mixed.example/a", async () => [{ address: "93.184.216.34", family: 4 }, { address: "10.0.0.5", family: 4 }]),
    (error: unknown) => error instanceof SsrfError && /mixed\.example/u.test(error.message) && /10\.0\.0\.5/u.test(error.message),
  );
});

test("a name that will not resolve is a refusal naming the host, never the resolver's words", async () => {
  await assert.rejects(
    vetUrl("https://gone.example/a", async () => {
      throw new Error("getaddrinfo ENOTFOUND gone.example");
    }),
    (error: unknown) => error instanceof SsrfError && /gone\.example/u.test(error.message) && !/ENOTFOUND/u.test(error.message),
  );
  await assert.rejects(vetUrl("https://empty.example/a", async () => []), SsrfError);
  // An answer that is not a literal address cannot be pinned to a socket, so it is not a page HUI reaches either.
  await assert.rejects(
    vetUrl("https://odd.example/a", async () => [{ address: "somewhere.internal", family: 4 }]),
    (error: unknown) => error instanceof SsrfError && /not an address/u.test(error.message),
  );
});
