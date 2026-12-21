// A stand-in for the ClamAV daemon the test API server is pointed at (CLAMD_HOST/CLAMD_PORT in env.js): answers PING,
// and INSTREAM with FOUND when the file holds the EICAR test string, OK otherwise.
import net from 'node:net';
import { E2E } from './env.js';

export const EICAR = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';
let server = null;
export const scanner = { scans: 0 };

export function startScanner() {
  return new Promise((resolve, reject) => {
    server = net.createServer((sock) => {
      let buf = Buffer.alloc(0);
      sock.on('error', () => {});
      sock.on('data', (d) => {
        buf = Buffer.concat([buf, d]);
        if (buf.toString('latin1').startsWith('zPING\0')) return sock.end('PONG\0');
        if (buf.length >= 14 && buf.subarray(-4).equals(Buffer.alloc(4))) {
          scanner.scans += 1;
          sock.end(buf.toString('latin1').includes('EICAR-STANDARD') ? 'stream: Eicar-Test-Signature FOUND\0' : 'stream: OK\0');
        }
      });
    });
    server.once('error', reject);
    server.listen(E2E.clamdPort, '127.0.0.1', resolve);
  });
}

export const stopScanner = () => new Promise((resolve) => (server ? server.close(() => { server = null; resolve(); }) : resolve()));
