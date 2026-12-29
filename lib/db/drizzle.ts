import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema';
import dotenv from 'dotenv';

dotenv.config();

if (!process.env.POSTGRES_URL) {
  throw new Error('POSTGRES_URL environment variable is not set');
}

// postgres.js 默认 pool max=10，且 idle_timeout=null（永不回收空闲连接）。
// Next.js dev/build 会 fork 多进程（worker 数 ≈ CPU 核数），每个 worker 会懒启动独立连接池。
// 20 核机器 × 10 默认连接 = 200，而 Postgres 默认 max_connections=100，瞬间打爆。
//
// 调小 pool 并启用空闲回收，兼顾单机吞吐和连接数安全。
const client = postgres(process.env.POSTGRES_URL, {
  max: 3,
  idle_timeout: 10,   // 空闲连接 10 秒后释放
  max_lifetime: 300,  // 单个连接最长活 5 分钟后重建
  connect_timeout: 10
});

export const db = drizzle(client, { schema });
