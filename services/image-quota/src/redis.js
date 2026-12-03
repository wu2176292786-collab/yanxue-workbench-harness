/**
 * Minimal RESP2 client — just enough to run the quota Lua scripts.
 *
 * The gateway services deliberately ship without third-party dependencies
 * (Node 24 runs the TypeScript sources directly). This client supports the
 * command shapes the quota uses (EVAL, PING, GET, HGETALL, DEL) over a single
 * connection with pipelining, a per-command timeout, and reconnect-on-demand.
 *
 * Semantics chosen for a quota service:
 * - A timed-out command poisons the connection (a late reply would be matched
 *   to the wrong caller), so the socket is destroyed and all pending commands
 *   are rejected. The next command reconnects.
 * - There is no retry inside a command; callers decide whether an error is
 *   safe to retry. The quota layer treats Redis errors as fail-closed.
 */
import { connect } from "node:net";
export class RedisReplyError extends Error {
    constructor(message) {
        super(message);
        this.name = "RedisReplyError";
    }
}
function encodeCommand(args) {
    const parts = [`*${args.length}\r\n`];
    for (const arg of args) {
        const text = String(arg);
        parts.push(`$${Buffer.byteLength(text, "utf8")}\r\n${text}\r\n`);
    }
    return Buffer.from(parts.join(""), "utf8");
}
function findLineEnd(buffer, from) {
    return buffer.indexOf("\r\n", from);
}
function parseReply(buffer, offset) {
    if (offset >= buffer.length)
        return null;
    const lineEnd = findLineEnd(buffer, offset);
    if (lineEnd < 0)
        return null;
    const marker = String.fromCharCode(buffer[offset]);
    const line = buffer.subarray(offset + 1, lineEnd).toString("utf8");
    switch (marker) {
        case "+":
            return { value: line, next: lineEnd + 2 };
        case "-":
            return { value: new RedisReplyError(line), next: lineEnd + 2 };
        case ":":
            return { value: Number(line), next: lineEnd + 2 };
        case "$": {
            const length = Number(line);
            if (length === -1)
                return { value: null, next: lineEnd + 2 };
            const start = lineEnd + 2;
            const end = start + length;
            if (buffer.length < end + 2)
                return null;
            return { value: buffer.subarray(start, end).toString("utf8"), next: end + 2 };
        }
        case "*": {
            const count = Number(line);
            if (count === -1)
                return { value: null, next: lineEnd + 2 };
            const items = [];
            let cursor = lineEnd + 2;
            for (let i = 0; i < count; i += 1) {
                const item = parseReply(buffer, cursor);
                if (!item)
                    return null;
                items.push(item.value);
                cursor = item.next;
            }
            return { value: items, next: cursor };
        }
        default:
            throw new Error(`unexpected RESP marker ${JSON.stringify(marker)}`);
    }
}
function parseRedisUrl(url) {
    const parsed = new URL(url);
    if (parsed.protocol !== "redis:") {
        throw new Error("YX_REDIS_URL must use the redis:// scheme");
    }
    const dbText = parsed.pathname.replace(/^\//, "");
    const db = dbText ? Number(dbText) : 0;
    if (!Number.isInteger(db) || db < 0) {
        throw new Error("YX_REDIS_URL has an invalid database index");
    }
    return {
        host: parsed.hostname || "127.0.0.1",
        port: parsed.port ? Number(parsed.port) : 6379,
        db,
        password: parsed.password ? decodeURIComponent(parsed.password) : null,
        username: parsed.username ? decodeURIComponent(parsed.username) : null,
    };
}
export class RedisClient {
    #target;
    #connectTimeoutMs;
    #commandTimeoutMs;
    #socket = null;
    #connecting = null;
    #buffer = Buffer.alloc(0);
    #pending = [];
    #closed = false;
    constructor(options) {
        this.#target = parseRedisUrl(options.url);
        this.#connectTimeoutMs = options.connectTimeoutMs ?? 2000;
        this.#commandTimeoutMs = options.commandTimeoutMs ?? 2000;
    }
    async command(args) {
        await this.#ensureConnected();
        const socket = this.#socket;
        if (!socket)
            throw new Error("redis connection is not available");
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                // A late reply cannot be matched safely: poison and reconnect.
                this.#failConnection(new Error("redis command timed out"));
            }, this.#commandTimeoutMs);
            timer.unref?.();
            this.#pending.push({ resolve, reject, timer });
            socket.write(encodeCommand(args));
        });
    }
    async ping() {
        const reply = await this.command(["PING"]);
        if (reply !== "PONG")
            throw new Error("unexpected PING reply");
    }
    async close() {
        this.#closed = true;
        this.#failConnection(new Error("redis client closed"));
    }
    #ensureConnected() {
        if (this.#closed)
            return Promise.reject(new Error("redis client closed"));
        if (this.#socket && !this.#socket.destroyed)
            return Promise.resolve();
        if (this.#connecting)
            return this.#connecting;
        this.#connecting = new Promise((resolve, reject) => {
            const socket = connect({ host: this.#target.host, port: this.#target.port });
            let settled = false;
            const timer = setTimeout(() => {
                socket.destroy();
                if (!settled) {
                    settled = true;
                    this.#connecting = null;
                    reject(new Error("redis connect timed out"));
                }
            }, this.#connectTimeoutMs);
            timer.unref?.();
            socket.once("connect", () => {
                clearTimeout(timer);
                this.#socket = socket;
                this.#buffer = Buffer.alloc(0);
                this.#attach(socket);
                // AUTH/SELECT are pipelined behind the connect; failures surface on the
                // first real command because replies are FIFO.
                if (this.#target.password) {
                    const authArgs = this.#target.username
                        ? ["AUTH", this.#target.username, this.#target.password]
                        : ["AUTH", this.#target.password];
                    this.#queueHandshake(socket, authArgs);
                }
                if (this.#target.db > 0)
                    this.#queueHandshake(socket, ["SELECT", String(this.#target.db)]);
                if (!settled) {
                    settled = true;
                    this.#connecting = null;
                    resolve();
                }
            });
            socket.once("error", (error) => {
                clearTimeout(timer);
                if (!settled) {
                    settled = true;
                    this.#connecting = null;
                    reject(error);
                }
            });
        });
        return this.#connecting;
    }
    #queueHandshake(socket, args) {
        socket.write(encodeCommand(args));
        // The reply is consumed by the read loop's handshake skip below.
        this.#pending.push({
            resolve: () => undefined,
            reject: () => undefined,
            timer: setTimeout(() => undefined, this.#commandTimeoutMs),
        });
        // Handshake timers must not keep the process alive.
        const pending = this.#pending[this.#pending.length - 1];
        if (pending)
            clearTimeout(pending.timer);
    }
    #attach(socket) {
        socket.on("data", (chunk) => {
            this.#buffer = this.#buffer.length === 0 ? chunk : Buffer.concat([this.#buffer, chunk]);
            try {
                for (;;) {
                    const parsed = parseReply(this.#buffer, 0);
                    if (!parsed)
                        break;
                    this.#buffer = this.#buffer.subarray(parsed.next);
                    const pending = this.#pending.shift();
                    if (!pending)
                        continue;
                    clearTimeout(pending.timer);
                    if (parsed.value instanceof RedisReplyError)
                        pending.reject(parsed.value);
                    else
                        pending.resolve(parsed.value);
                }
            }
            catch (error) {
                this.#failConnection(error instanceof Error ? error : new Error(String(error)));
            }
        });
        socket.on("error", (error) => this.#failConnection(error));
        socket.on("close", () => {
            if (this.#socket === socket)
                this.#socket = null;
            this.#failConnection(new Error("redis connection closed"));
        });
    }
    #failConnection(error) {
        const socket = this.#socket;
        this.#socket = null;
        this.#buffer = Buffer.alloc(0);
        const pending = this.#pending;
        this.#pending = [];
        for (const item of pending) {
            clearTimeout(item.timer);
            item.reject(error);
        }
        if (socket)
            socket.destroy();
    }
}
