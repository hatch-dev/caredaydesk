// The internet connection a request came from, to tell whether two requests share one.
import net from 'node:net';

/**
 * An IPv4 address as it is; an IPv6 address as its first half ("2001:db8:1:2::/64"), which a connection keeps while
 * each device on it changes the rest. Null when it isn't an address.
 */
export function networkOf(ip) {
  const s = String(ip ?? '').replace(/^::ffff:(?=\d+\.)/i, '').replace(/%.*$/, '');
  if (net.isIPv4(s)) return s;
  if (!net.isIPv6(s)) return null;
  // An IPv4 ending is two groups of the second half, which isn't kept.
  const [head, tail] = s.replace(/[\d.]+\.\d+$/, '0:0').split('::').map((part) => part.split(':').filter(Boolean));
  const groups = tail ? [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail] : head;
  return `${groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(':')}::/64`;
}
