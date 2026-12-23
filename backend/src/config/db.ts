import { PrismaClient } from "../generated/client.js";
import type { Prisma } from "../generated/client.js";
import { PrismaPg } from "@prisma/adapter-pg";
import { once } from "node:events";
import { Pool, type PoolClient } from "pg";

const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
});

// pool.end() resolves once it has asked its connections to close, not once they
// have closed, so track the open ones here for disconnectDB to wait on.
const openClients = new Set<PoolClient>();
pool.on("connect", (client) => openClients.add(client));
pool.on("remove", (client) => openClients.delete(client));

const adapter = new PrismaPg(pool);

const prismaLog: (Prisma.LogLevel | Prisma.LogDefinition)[] =
    process.env.PRISMA_QUERY_EVENTS === "1"
        ? process.env.NODE_ENV === "development"
            ? ["error", "warn", { emit: "event", level: "query" }]
            : ["error", { emit: "event", level: "query" }]
        : process.env.NODE_ENV === "development"
            ? ["query", "error", "warn"]
            : ["error"];

const prisma = new PrismaClient({
    adapter,
    log: prismaLog,
});

const connectDB = async () => {
    try {
        await prisma.$connect()
        console.log("DB connected via prisma")
    } catch (e) {
        console.log(`DB connection error, ${e}`)
        process.exit(1)
    }
}

const CLOSE_TIMEOUT_MS = 5_000;

const disconnectDB = async () => {
    await prisma.$disconnect()
    await pool.end()

    // Bounded so an unresponsive database cannot hold up shutdown.
    const signal = AbortSignal.timeout(CLOSE_TIMEOUT_MS);
    try {
        while (openClients.size > 0) await once(pool, "remove", { signal });
    } catch (error) {
        if (!signal.aborted) throw error;
        console.warn(`${openClients.size} database connection(s) still open after ${CLOSE_TIMEOUT_MS} ms`);
    }
}

export {prisma, connectDB, disconnectDB}
