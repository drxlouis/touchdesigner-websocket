import { describe, expect, test } from "bun:test";
import type { NetworkInterfaceInfo } from "node:os";
import { listPrivateIPv4Addresses, resolveLanHost } from "../start-lan";

function entry(address: string, internal = false): NetworkInterfaceInfo {
  return {
    address,
    family: "IPv4",
    internal,
    netmask: "255.255.255.0",
    cidr: 24,
    mac: "00:00:00:00:00:00",
  };
}

describe("LAN coordinator host selection", () => {
  test("selects the only private IPv4 address", () => {
    const interfaces = {
      lo0: [entry("127.0.0.1", true)],
      en0: [entry("192.168.10.8")],
      utun0: [entry("169.254.2.1")],
    };

    expect(listPrivateIPv4Addresses(interfaces)).toEqual([
      { name: "en0", address: "192.168.10.8" },
    ]);
    expect(resolveLanHost(undefined, interfaces)).toBe("192.168.10.8");
  });

  test("requires explicit selection when multiple private addresses exist", () => {
    const interfaces = {
      en0: [entry("192.168.10.8")],
      en5: [entry("10.0.0.9")],
    };

    expect(() => resolveLanHost(undefined, interfaces)).toThrow("Meerdere private LAN-adressen");
    expect(resolveLanHost("10.0.0.9", interfaces)).toBe("10.0.0.9");
  });

  test("rejects public, malformed, or wildcard configured addresses", () => {
    for (const address of ["8.8.8.8", "192.168.1", "0.0.0.0", "127.0.0.1"]) {
      expect(() => resolveLanHost(address, {})).toThrow("specifiek IPv4-adres");
    }
  });

  test("rejects a stale private address that is no longer assigned to the MacBook", () => {
    expect(() => resolveLanHost("192.168.10.8", {
      en0: [entry("10.0.0.9")],
    })).toThrow("niet gekoppeld aan deze MacBook");
  });

  test("fails with a clear message when no private address is available", () => {
    expect(() => resolveLanHost(undefined, {
      en0: [entry("169.254.1.1")],
    })).toThrow("Geen private LAN-adres gevonden");
  });
});
