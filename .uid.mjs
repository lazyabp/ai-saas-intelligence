import fs from 'node:fs';
import postgres from 'postgres';
const url = fs.readFileSync('.env','utf8').match(/^POSTGRES_URL=(.*)$/m)[1];
const sql = postgres(url, { max: 1 });
const u = await sql`select id, email, platform_role from users order by id limit 3`;
console.log(JSON.stringify(u));
await sql.end();
