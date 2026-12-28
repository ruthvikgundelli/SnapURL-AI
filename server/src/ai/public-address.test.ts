import { describe, expect, it } from "vitest";
import { IANA_REGISTRIES } from "./address-registries.js";
import { createAddressCheck, isPublicAddress } from "./public-address.js";

const F5 = "ffff:ffff:ffff:ffff:ffff";
const F6 = `${F5}:ffff`;
const F7 = `${F6}:ffff`;

// [range, first address, last address, address just before, is it public?, address just after, is it public?]
// Written by hand rather than calculated, so a mistake in the code cannot hide in the test.
type Row = [string, string, string, string | null, boolean, string | null, boolean];

const IPV4_SPECIAL: Row[] = [
  ["0.0.0.0/8", "0.0.0.0", "0.255.255.255", null, false, "1.0.0.0", true],
  ["0.0.0.0/32", "0.0.0.0", "0.0.0.0", null, false, "0.0.0.1", false],
  ["10.0.0.0/8", "10.0.0.0", "10.255.255.255", "9.255.255.255", true, "11.0.0.0", true],
  ["100.64.0.0/10", "100.64.0.0", "100.127.255.255", "100.63.255.255", true, "100.128.0.0", true],
  ["127.0.0.0/8", "127.0.0.0", "127.255.255.255", "126.255.255.255", true, "128.0.0.0", true],
  ["169.254.0.0/16", "169.254.0.0", "169.254.255.255", "169.253.255.255", true, "169.255.0.0", true],
  ["172.16.0.0/12", "172.16.0.0", "172.31.255.255", "172.15.255.255", true, "172.32.0.0", true],
  ["192.0.0.0/24", "192.0.0.0", "192.0.0.255", "191.255.255.255", true, "192.0.1.0", true],
  ["192.0.0.0/29", "192.0.0.0", "192.0.0.7", "191.255.255.255", true, "192.0.0.8", false],
  ["192.0.0.8/32", "192.0.0.8", "192.0.0.8", "192.0.0.7", false, "192.0.0.9", false],
  ["192.0.0.9/32", "192.0.0.9", "192.0.0.9", "192.0.0.8", false, "192.0.0.10", false],
  ["192.0.0.10/32", "192.0.0.10", "192.0.0.10", "192.0.0.9", false, "192.0.0.11", false],
  ["192.0.0.170/32", "192.0.0.170", "192.0.0.170", "192.0.0.169", false, "192.0.0.171", false],
  ["192.0.0.171/32", "192.0.0.171", "192.0.0.171", "192.0.0.170", false, "192.0.0.172", false],
  ["192.0.2.0/24", "192.0.2.0", "192.0.2.255", "192.0.1.255", true, "192.0.3.0", true],
  ["192.31.196.0/24", "192.31.196.0", "192.31.196.255", "192.31.195.255", true, "192.31.197.0", true],
  ["192.52.193.0/24", "192.52.193.0", "192.52.193.255", "192.52.192.255", true, "192.52.194.0", true],
  ["192.88.99.0/24", "192.88.99.0", "192.88.99.255", "192.88.98.255", true, "192.88.100.0", true],
  ["192.88.99.2/32", "192.88.99.2", "192.88.99.2", "192.88.99.1", false, "192.88.99.3", false],
  ["192.168.0.0/16", "192.168.0.0", "192.168.255.255", "192.167.255.255", true, "192.169.0.0", true],
  ["192.175.48.0/24", "192.175.48.0", "192.175.48.255", "192.175.47.255", true, "192.175.49.0", true],
  ["198.18.0.0/15", "198.18.0.0", "198.19.255.255", "198.17.255.255", true, "198.20.0.0", true],
  ["198.51.100.0/24", "198.51.100.0", "198.51.100.255", "198.51.99.255", true, "198.51.101.0", true],
  ["203.0.113.0/24", "203.0.113.0", "203.0.113.255", "203.0.112.255", true, "203.0.114.0", true],
  ["240.0.0.0/4", "240.0.0.0", "255.255.255.255", "239.255.255.255", false, null, false],
  ["255.255.255.255/32", "255.255.255.255", "255.255.255.255", "255.255.255.254", false, null, false],
];

const IPV6_SPECIAL: Row[] = [
  ["::1/128", "::1", "::1", "::", false, "::2", false],
  ["::/128", "::", "::", null, false, "::1", false],
  ["::ffff:0:0/96", "::ffff:0:0", "::ffff:ffff:ffff", "::fffe:ffff:ffff", false, "::1:0:0:0", false],
  ["64:ff9b::/96", "64:ff9b::", "64:ff9b::ffff:ffff", `64:ff9a:${F6}`, false, "64:ff9b::1:0:0", false],
  ["64:ff9b:1::/48", "64:ff9b:1::", `64:ff9b:1:${F5}`, `64:ff9b:0:${F5}`, false, "64:ff9b:2::", false],
  ["100::/64", "100::", "100::ffff:ffff:ffff:ffff", `ff:${F7}`, false, "100:0:0:1::", false],
  ["100:0:0:1::/64", "100:0:0:1::", "100::1:ffff:ffff:ffff:ffff", "100::ffff:ffff:ffff:ffff", false, "100:0:0:2::", false],
  ["2001::/23", "2001::", `2001:1ff:${F6}`, `2000:${F7}`, false, "2001:200::", true],
  ["2001::/32", "2001::", `2001:0:${F6}`, `2000:${F7}`, false, "2001:1::", false],
  ["2001:1::1/128", "2001:1::1", "2001:1::1", "2001:1::", false, "2001:1::2", false],
  ["2001:1::2/128", "2001:1::2", "2001:1::2", "2001:1::1", false, "2001:1::3", false],
  ["2001:1::3/128", "2001:1::3", "2001:1::3", "2001:1::2", false, "2001:1::4", false],
  ["2001:2::/48", "2001:2::", `2001:2:0:${F5}`, `2001:1:${F6}`, false, "2001:2:1::", false],
  ["2001:3::/32", "2001:3::", `2001:3:${F6}`, `2001:2:${F6}`, false, "2001:4::", false],
  ["2001:4:112::/48", "2001:4:112::", `2001:4:112:${F5}`, `2001:4:111:${F5}`, false, "2001:4:113::", false],
  ["2001:10::/28", "2001:10::", `2001:1f:${F6}`, `2001:f:${F6}`, false, "2001:20::", false],
  ["2001:20::/28", "2001:20::", `2001:2f:${F6}`, `2001:1f:${F6}`, false, "2001:30::", false],
  ["2001:30::/28", "2001:30::", `2001:3f:${F6}`, `2001:2f:${F6}`, false, "2001:40::", false],
  ["2001:db8::/32", "2001:db8::", `2001:db8:${F6}`, `2001:db7:${F6}`, true, "2001:db9::", true],
  ["2002::/16", "2002::", `2002:${F7}`, `2001:${F7}`, false, "2003::", true],
  ["2620:4f:8000::/48", "2620:4f:8000::", `2620:4f:8000:${F5}`, `2620:4f:7fff:${F5}`, true, "2620:4f:8001::", true],
  ["3fff::/20", "3fff::", `3fff:fff:${F6}`, `3ffe:${F7}`, false, "3fff:1000::", false],
  ["5f00::/16", "5f00::", `5f00:${F7}`, `5eff:${F7}`, false, "5f01::", false],
  ["fc00::/7", "fc00::", `fdff:${F7}`, `fbff:${F7}`, false, "fe00::", false],
  ["fe80::/10", "fe80::", `febf:${F7}`, `fe7f:${F7}`, false, "fec0::", false],
];

// [range, first address, last address] of every IPv6 block allocated to a regional registry.
const IPV6_ALLOCATED: [string, string, string][] = [
  ["2001:200::/23", "2001:200::", `2001:3ff:${F6}`],
  ["2001:400::/23", "2001:400::", `2001:5ff:${F6}`],
  ["2001:600::/23", "2001:600::", `2001:7ff:${F6}`],
  ["2001:800::/22", "2001:800::", `2001:bff:${F6}`],
  ["2001:c00::/23", "2001:c00::", `2001:dff:${F6}`],
  ["2001:e00::/23", "2001:e00::", `2001:fff:${F6}`],
  ["2001:1200::/23", "2001:1200::", `2001:13ff:${F6}`],
  ["2001:1400::/22", "2001:1400::", `2001:17ff:${F6}`],
  ["2001:1800::/23", "2001:1800::", `2001:19ff:${F6}`],
  ["2001:1a00::/23", "2001:1a00::", `2001:1bff:${F6}`],
  ["2001:1c00::/22", "2001:1c00::", `2001:1fff:${F6}`],
  ["2001:2000::/19", "2001:2000::", `2001:3fff:${F6}`],
  ["2001:4000::/23", "2001:4000::", `2001:41ff:${F6}`],
  ["2001:4200::/23", "2001:4200::", `2001:43ff:${F6}`],
  ["2001:4400::/23", "2001:4400::", `2001:45ff:${F6}`],
  ["2001:4600::/23", "2001:4600::", `2001:47ff:${F6}`],
  ["2001:4800::/23", "2001:4800::", `2001:49ff:${F6}`],
  ["2001:4a00::/23", "2001:4a00::", `2001:4bff:${F6}`],
  ["2001:4c00::/23", "2001:4c00::", `2001:4dff:${F6}`],
  ["2001:5000::/20", "2001:5000::", `2001:5fff:${F6}`],
  ["2001:8000::/19", "2001:8000::", `2001:9fff:${F6}`],
  ["2001:a000::/20", "2001:a000::", `2001:afff:${F6}`],
  ["2001:b000::/20", "2001:b000::", `2001:bfff:${F6}`],
  ["2003::/18", "2003::", `2003:3fff:${F6}`],
  ["2400::/12", "2400::", `240f:${F7}`],
  ["2410::/12", "2410::", `241f:${F7}`],
  ["2600::/12", "2600::", `260f:${F7}`],
  ["2610::/23", "2610::", `2610:1ff:${F6}`],
  ["2620::/23", "2620::", `2620:1ff:${F6}`],
  ["2630::/12", "2630::", `263f:${F7}`],
  ["2800::/12", "2800::", `280f:${F7}`],
  ["2a00::/12", "2a00::", `2a0f:${F7}`],
  ["2a10::/12", "2a10::", `2a1f:${F7}`],
  ["2c00::/12", "2c00::", `2c0f:${F7}`],
];

describe("IPv4 address blocks", () => {
  it("gives each of the 256 /8 blocks exactly one status, with the registry's totals", () => {
    const statuses = new Map<number, string>();
    for (const [first, last, status] of IANA_REGISTRIES.ipv4Blocks) {
      for (let block = first; block <= last; block++) {
        expect(statuses.has(block), `${block}/8 is listed twice`).toBe(false);
        statuses.set(block, status);
      }
    }
    const count = (status: string) => [...statuses.values()].filter((value) => value === status).length;
    expect(statuses.size).toBe(256);
    expect([count("ALLOCATED"), count("LEGACY"), count("RESERVED")]).toEqual([129, 92, 35]);
  });

  it("accepts only 1/8-9/8, 11/8-126/8 and 128/8-223/8", () => {
    for (let block = 0; block < 256; block++) {
      const eligible = (block >= 1 && block <= 9) || (block >= 11 && block <= 126) || (block >= 128 && block <= 223);
      // x.200.0.1 is outside every special-purpose range in the eligible blocks.
      expect(isPublicAddress(`${block}.200.0.1`), `${block}/8`).toBe(eligible);
    }
  });

  it.each(["1.0.0.0", "9.255.255.255", "11.0.0.0", "126.255.255.255", "128.0.0.0", "223.255.255.255"])(
    "accepts %s, at the edge of an accepted run",
    (address) => expect(isPublicAddress(address)).toBe(true),
  );

  it.each([
    "0.255.255.255", "10.0.0.0", "10.255.255.255", "127.0.0.0", "127.255.255.255",
    "224.0.0.0", "240.0.0.0", "255.255.255.254", "255.255.255.255",
  ])("refuses %s, just outside an accepted run or reserved", (address) =>
    expect(isPublicAddress(address)).toBe(false),
  );

  it("refuses a block that is unallocated, missing or has an unknown status", () => {
    const check = createAddressCheck({
      ...IANA_REGISTRIES,
      ipv4Blocks: [[1, 1, "ALLOCATED"], [2, 2, "UNALLOCATED"], [4, 4, "SOMETHING NEW"], [5, 5, "LEGACY"]],
    });
    expect(["1.1.1.1", "2.1.1.1", "3.1.1.1", "4.1.1.1", "5.1.1.1"].map(check)).toEqual([true, false, false, false, true]);
  });
});

describe("special-purpose ranges", () => {
  it("tests every range in our copy of the registries", () => {
    expect(IPV4_SPECIAL.map(([range]) => range)).toEqual(IANA_REGISTRIES.ipv4Special);
    expect(IPV6_SPECIAL.map(([range]) => range)).toEqual(IANA_REGISTRIES.ipv6Special);
  });

  it.each([...IPV4_SPECIAL, ...IPV6_SPECIAL])(
    "refuses both ends of %s and judges each neighbour on its own",
    (_range, first, last, before, beforeIsPublic, after, afterIsPublic) => {
      expect(isPublicAddress(first), first).toBe(false);
      expect(isPublicAddress(last), last).toBe(false);
      if (before !== null) expect(isPublicAddress(before), before).toBe(beforeIsPublic);
      if (after !== null) expect(isPublicAddress(after), after).toBe(afterIsPublic);
    },
  );
});

describe("IPv6 address blocks", () => {
  it("tests every allocated block in our copy of the registry", () => {
    expect(IPV6_ALLOCATED.map(([range]) => range)).toEqual(IANA_REGISTRIES.ipv6Allocated);
  });

  it.each(IPV6_ALLOCATED)("accepts both ends of %s", (_range, first, last) => {
    expect(isPublicAddress(first), first).toBe(true);
    expect(isPublicAddress(last), last).toBe(true);
  });

  it.each([
    "2000::1", "2001:1000::1", "2001:4e00::1", "2001:6000::1", "2001:c000::1", "2003:4000::1", "2420::1",
    "2610:200::1", "2620:200::1", "2640::1", "2810::1", "2a20::1", "2c10::1", "2d00::1", "3000::1", "3ffe::1",
    "4000::1", "ff02::1",
  ])("refuses %s, which is not allocated to a regional registry", (address) =>
    expect(isPublicAddress(address)).toBe(false),
  );
});

describe("addresses that carry another address", () => {
  // All of these contain 8.8.8.8, which is public on its own.
  it.each([
    ["IPv4-mapped, dotted", "::ffff:8.8.8.8"],
    ["IPv4-mapped, hex", "::ffff:808:808"],
    ["IPv4-mapped, written in full", "0:0:0:0:0:ffff:0808:0808"],
    ["IPv4-compatible", "::8.8.8.8"],
    ["NAT64", "64:ff9b::8.8.8.8"],
    ["local-use NAT64", "64:ff9b:1::808:808"],
    ["6to4", "2002:808:808::1"],
    ["Teredo", "2001:0:808:808::1"],
  ])("refuses %s", (_form, address) => expect(isPublicAddress(address)).toBe(false));

  it.each(["::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:169.254.169.254", "::FFFF:A00:1"])(
    "refuses %s, a private address in mapped form",
    (address) => expect(isPublicAddress(address)).toBe(false),
  );
});

describe("isPublicAddress", () => {
  it.each(["1.1.1.1", "8.8.8.8", "93.184.215.14", "2606:4700:4700::1111", "2001:4860:4860::8888", "2A00:1450:4001:80B::200E"])(
    "accepts the public address %s",
    (address) => expect(isPublicAddress(address)).toBe(true),
  );

  it("refuses Azure's internal platform address, but not its neighbours", () => {
    expect(isPublicAddress("168.63.129.16")).toBe(false);
    expect(isPublicAddress("168.63.129.15")).toBe(true);
    expect(isPublicAddress("168.63.129.17")).toBe(true);
  });

  // Node's own isIP accepts zone identifiers.
  it.each(["fe80::1%en0", "2606:4700:4700::1111%en0", "2606:4700:4700::1111%1"])(
    "refuses the zone identifier in %s",
    (address) => expect(isPublicAddress(address)).toBe(false),
  );

  it.each([
    "", " ", "example.com", "localhost", "8.8.8", "8.8.8.8.8", "8.8.8.256", "08.8.8.8", "0x8.8.8.8", "134744072",
    " 8.8.8.8", "8.8.8.8 ", "8.8.8.8\n", "8.8.8.8:80", "8.8.8.8/32", "[2606:4700:4700::1111]", "2606:4700:::1111",
    "2606:4700:4700::1111::1", "2606:4700:4700::11111",
  ])("refuses %j, which is not an IP address", (address) => expect(isPublicAddress(address)).toBe(false));
});
