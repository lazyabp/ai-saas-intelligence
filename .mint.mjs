import fs from 'node:fs';
import { SignJWT } from 'jose';
const env = fs.readFileSync('.env','utf8');
const secret = env.match(/^AUTH_SECRET=(.*)$/m)[1].trim();
const key = new TextEncoder().encode(secret);
const exp = new Date(Date.now() + 24*3600*1000);
const tok = await new SignJWT({ user: { id: 7 }, expires: exp.toISOString() })
  .setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1 day').sign(key);
console.log(tok);
