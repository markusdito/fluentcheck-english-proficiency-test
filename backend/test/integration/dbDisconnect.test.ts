import assert from "node:assert/strict";
import net from "node:net";
import { after, before, test } from "node:test";
import { once } from "node:events";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";

// Every other integration file stops its Postgres container right after
// disconnectDB(). If a connection is still open at that point, Postgres ends it
// with "terminating connection due to administrator command" and node:test fails
// the whole file. A proxy that delivers the goodbye late makes that race certain.
const GOODBYE_DELAY_MS = 300;
const TERMINATE = 0x58; // "X"

let container: StartedPostgreSqlContainer;
let proxy: net.Server;
let openConnections = 0;
let totalConnections = 0;

before(async () => {
  container = await new PostgreSqlContainer("postgres:17-alpine").start();
  proxy = net.createServer({ allowHalfOpen: true }, (client) => {
    openConnections += 1;
    totalConnections += 1;
    const upstream = net.connect(container.getPort(), container.getHost());
    client.on("data", (chunk) => {
      const isGoodbye = chunk.length === 5 && chunk[0] === TERMINATE;
      if (isGoodbye) setTimeout(() => upstream.end(chunk), GOODBYE_DELAY_MS);
      else upstream.write(chunk);
    });
    upstream.on("data", (chunk) => client.write(chunk));
    upstream.on("close", () => {
      openConnections -= 1;
      client.end();
    });
    upstream.on("error", () => client.destroy());
    client.on("error", () => upstream.destroy());
  }).listen(0, "127.0.0.1");
  await once(proxy, "listening");

  const url = new URL(container.getConnectionUri());
  url.hostname = "127.0.0.1";
  url.port = String((proxy.address() as net.AddressInfo).port);
  process.env.DATABASE_URL = url.toString();
}, { timeout: 120_000 });

after(async () => {
  if (container) await container.stop();
  if (proxy) proxy.close();
}, { timeout: 120_000 });

test("disconnectDB waits until every database connection has closed", async () => {
  const { prisma, disconnectDB } = await import("../../src/config/db.js");
  await Promise.all([1, 2, 3].map(() => prisma.$queryRaw`SELECT 1 AS ok FROM pg_sleep(0.2)`));
  assert.equal(totalConnections, 3, "the queries should have used three connections");

  await disconnectDB();

  assert.equal(openConnections, 0);
});
