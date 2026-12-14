import { networkInterfaces } from "node:os";
import type { NetworkInterfaceInfo } from "node:os";
import { createMacbookServer } from "./server";

type InterfaceMap = Record<string, NetworkInterfaceInfo[] | undefined>;

export function listPrivateIPv4Addresses(interfaces: InterfaceMap = networkInterfaces()) {
  return Object.entries(interfaces).flatMap(([name, addresses]) => (
    (addresses ?? [])
      .filter((entry) => !entry.internal && isPrivateIPv4(entry.address)
        && (entry.family === "IPv4" || entry.family === 4))
      .map((entry) => ({ name, address: entry.address }))
  ));
}

export function resolveLanHost(
  configuredHost: string | undefined,
  interfaces: InterfaceMap = networkInterfaces(),
) {
  if (configuredHost) {
    if (!isPrivateIPv4(configuredHost)) {
      throw new Error("SCHERVEN_HOST moet een specifiek IPv4-adres op het private LAN zijn.");
    }
    if (!listPrivateIPv4Addresses(interfaces).some(({ address }) => address === configuredHost)) {
      throw new Error(
        `SCHERVEN_HOST=${configuredHost} is niet gekoppeld aan deze MacBook. Verwijder de oude waarde of kies het actuele IoT-adres.`,
      );
    }
    return configuredHost;
  }

  const candidates = listPrivateIPv4Addresses(interfaces);
  if (candidates.length === 1) return candidates[0]!.address;
  if (candidates.length === 0) {
    throw new Error("Geen private LAN-adres gevonden. Verbind de MacBook met de IoT-router.");
  }
  const addresses = candidates.map(({ name, address }) => `${name}: ${address}`).join(", ");
  throw new Error(
    `Meerdere private LAN-adressen gevonden (${addresses}). Stel SCHERVEN_HOST in op het adres van de IoT-router.`,
  );
}

function isPrivateIPv4(address: string) {
  const octets = address.split(".").map(Number);
  if (octets.length !== 4 || octets.some((value) => !Number.isInteger(value) || value < 0 || value > 255)) {
    return false;
  }
  const [first, second] = octets;
  return first === 10
    || (first === 172 && second! >= 16 && second! <= 31)
    || (first === 192 && second === 168);
}

if (import.meta.main) {
  const hostname = resolveLanHost(process.env.SCHERVEN_HOST);
  const app = createMacbookServer({ hostname });
  console.log(`MacBook-coördinator actief op http://${hostname}:${app.server.port}`);
  console.log("LAN-adres is specifiek geselecteerd; gebruik de Pi's op hetzelfde vertrouwde IoT-netwerk.");
}
