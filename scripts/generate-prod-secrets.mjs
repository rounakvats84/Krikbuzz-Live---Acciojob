#!/usr/bin/env node
/**
 * Generates fresh production secrets to stdout (NEVER writes to tracked files).
 * Usage: node scripts/generate-prod-secrets.mjs
 */
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

function generateVapidKeysFallback() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
  });
  const pubJwk = publicKey.export({ format: 'jwk' });
  const privJwk = privateKey.export({ format: 'jwk' });

  // Uncompressed P-256 public key = 0x04 || x (32 bytes) || y (32 bytes) -> 65 bytes base64url
  const x = Buffer.from(pubJwk.x, 'base64url');
  const y = Buffer.from(pubJwk.y, 'base64url');
  const rawPub = Buffer.concat([Buffer.from([0x04]), x, y]);
  const rawPriv = Buffer.from(privJwk.d, 'base64url');

  return {
    publicKey: rawPub.toString('base64url'),
    privateKey: rawPriv.toString('base64url'),
  };
}

function generateVapidKeys() {
  try {
    const require = createRequire(import.meta.url);
    const webpush = require('../server/node_modules/web-push');
    if (webpush && typeof webpush.generateVAPIDKeys === 'function') {
      return webpush.generateVAPIDKeys();
    }
  } catch {
    // Fallback to Node built-in P-256 EC key generation
  }
  return generateVapidKeysFallback();
}

function generateStrongPassword(length = 32) {
  // URL-safe alphanumeric password (safe inside postgresql://user:pass@host URIs without percent-encoding)
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i++) {
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out;
}

const jwtSecret = crypto.randomBytes(64).toString('hex');
const postgresPassword = generateStrongPassword(32);
const vapid = generateVapidKeys();

console.log('# Generated Krikbuzz Live Production Secrets (copy into .env.prod on EC2 — NEVER commit)');
console.log(`POSTGRES_PASSWORD=${postgresPassword}`);
console.log(`JWT_SECRET=${jwtSecret}`);
console.log(`VAPID_PUBLIC_KEY=${vapid.publicKey}`);
console.log(`VAPID_PRIVATE_KEY=${vapid.privateKey}`);
