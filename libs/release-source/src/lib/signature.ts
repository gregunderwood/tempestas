import { spawn } from 'node:child_process';
import { resolve } from 'node:path';

/** Returns the text a clearsigned file signs, or throws when the keyring did not sign it. */
export type SignatureVerifier = (signedText: Buffer) => Promise<string>;

const GPGV_TIMEOUT_MILLISECONDS = 10_000;

export class SignatureProblem extends Error {}

/** As apt and the mirror check InRelease: gpgv against the archive keyring, and nothing else trusted. */
export function verifyWithGpgv(keyring: string): SignatureVerifier {
  return (signedText) =>
    new Promise((resolveText, reject) => {
      const gpgv = spawn(
        'gpgv',
        ['--keyring', resolve(keyring), '--output', '-', '-'],
        { timeout: GPGV_TIMEOUT_MILLISECONDS },
      );
      const output: Buffer[] = [];
      const errors: Buffer[] = [];
      gpgv.stdout.on('data', (chunk: Buffer) => output.push(chunk));
      gpgv.stderr.on('data', (chunk: Buffer) => errors.push(chunk));
      gpgv.on('error', (error) =>
        reject(new SignatureProblem(`gpgv could not run: ${error.message}`)),
      );
      gpgv.on('close', (exitCode) => {
        if (exitCode === 0) {
          resolveText(Buffer.concat(output).toString('utf8'));
          return;
        }
        reject(
          new SignatureProblem(
            `InRelease is not signed by the release key in ${keyring}: ${Buffer.concat(errors).toString('utf8').trim()}`,
          ),
        );
      });
      // gpgv may exit before it reads everything; its exit code then says why, not the broken pipe.
      gpgv.stdin.on('error', () => undefined);
      gpgv.stdin.end(signedText);
    });
}
