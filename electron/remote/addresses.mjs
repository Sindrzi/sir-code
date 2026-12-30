// The addresses a phone on the same network could reach this computer at.

import os from 'node:os'

const isTailscale = (address) => {
  const [a, b] = address.split('.').map(Number)
  return a === 100 && b >= 64 && b < 128
}
/** Networks that exist only inside this computer, for virtual machines and containers. */
const isVirtual = (name) => /vethernet|virtual|vmware|vbox|docker|^br-|^veth|wsl/i.test(name)

/** `[{ address, name }]`, the likeliest first. */
export function networkAddresses(interfaces = os.networkInterfaces()) {
  const rank = (entry) => (isVirtual(entry.name) ? 2 : entry.name === 'Tailscale' ? 1 : 0)
  return Object.entries(interfaces)
    .flatMap(([name, list]) => (list ?? []).map((entry) => ({ ...entry, name })))
    .filter((entry) => (entry.family === 'IPv4' || entry.family === 4) && !entry.internal && !entry.address.startsWith('169.254.'))
    .map(({ address, name }) => ({ address, name: isTailscale(address) ? 'Tailscale' : name }))
    .sort((a, b) => rank(a) - rank(b))
}
