//An example copy from BlarionAntiCheat (My another project)

import { world, system } from "@minecraft/server";
import config from "./config.js";

const commands = {};

class seudpNetworkError extends Error {
    constructor(message, datapack) {
        super(message);
        this.name = this.constructor.name;
        this.message = `${message}\nDataPack:${datapack}`;
        this.stack = new Error().stack;
    }
}

class seudpUnexpectedTypeError extends Error {
    constructor(message, type) {
        super(message);
        this.name = this.constructor.name;
        this.message = `${message}\nUnexpected type "${type}" to parse, allowed type: "undefined","boolean","number","string" (or array / object only include them)`;
        this.stack = new Error().stack;
    }
}

function generateUUID() {
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
        const r = (Math.random() * 16) | 0;
        const v = c === 'x' ? r : (r & 0x3 | 0x8);
        return v.toString(16);
    });
}

export class seudpClient {
    #promises = new Map(); // 存储等待回复的 Promise
    #timeout = 5000;      // 默认超时时间（毫秒）
    #eventSubscribers = {
        packetReceiveAfterEvent: {}
    }

    constructor(data) {
        this.namespace = data.namespace;
        this.name = data.name;
        this.description = data.description;
        this.chatModifiers = [];

        this.afterEvents = {
            packetReceive: {
                subscribe: (callback) => {
                    const uuid = generateUUID();
                    this.#eventSubscribers.packetReceiveAfterEvent[uuid] = callback
                    return uuid;
                },
                unsubscribe: (uuid) => {
                    delete this.#eventSubscribers.packetReceiveAfterEvent[uuid];
                    return true;
                }
            }
        }

        Object.freeze(this.afterEvents);

        system.afterEvents.scriptEventReceive.subscribe(({ id, message }) => {
            try {
                if (id !== "seudp:udp") return;

                const datapack = JSON.parse(message);

                if (datapack.receiver !== `${this.namespace}:${this.name}`) return;

                if (datapack.replyfor&&datapack.type==="response") {
                    const pending = this.#promises.get(datapack.replyfor);
                    if (pending) {
                        pending.resolve(datapack.value);
                        this.#promises.delete(datapack.replyfor);
                    }
                }

                for (const callback of Object.values(this.#eventSubscribers.packetReceiveAfterEvent)) {
                    callback({
                        sender: datapack.sender,
                        type: datapack.type,
                        value:datapack.value
                    })
                }

            } catch (error) {
                throw new seudpNetworkError(error, message);
            }
        });
    }

    safeStringify(datapack) {
        const pathStack = ['root'];
        const visited = new WeakSet();

        return JSON.stringify(datapack, function (key, value) {
            const parentPath = pathStack[pathStack.length - 1];
            const currentPath = key ? `${parentPath}.${key}` : parentPath;

            if (value !== null && typeof value === 'object') {
                if (visited.has(value)) {
                    throw new seudpUnexpectedTypeError(
                        `Circular reference detected at "${currentPath}"`,
                        "circular"
                    );
                }
                visited.add(value);
                pathStack.push(currentPath);
            }

            const type = typeof value;
            if (type === 'function') {
                throw new seudpUnexpectedTypeError(
                    `Unexpected function at "${currentPath}"`,
                    "function"
                );
            }
            if (type === 'symbol') {
                throw new seudpUnexpectedTypeError(
                    `Unexpected symbol at "${currentPath}"`,
                    "symbol"
                );
            }
            if (type === 'bigint') {
                throw new seudpUnexpectedTypeError(
                    `Unexpected bigint at "${currentPath}"`,
                    "bigint"
                );
            }
            if (type === 'number' && !Number.isFinite(value)) {
                throw new seudpUnexpectedTypeError(
                    `Invalid number at "${currentPath}": ${value} is not JSON-serializable`,
                    "number"
                );
            }

            return value;
        });
    }

    sendPacket(datapack, timeout = this.#timeout) {
        return new Promise((resolve, reject) => {
            const uuid = generateUUID();
            datapack.uuid = uuid;
            datapack.sender = datapack.sender || config.packetSenderId;

            const timer = system.runTimeout(() => {
                this.#promises.delete(uuid);
                reject(new seudpNetworkError(
                    `Request timeout after ${timeout}ms`,
                    this.safeStringify(datapack)
                ));
            }, Math.ceil(timeout / 50)); // Minecraft tick ≈ 50ms

            this.#promises.set(uuid, {
                resolve: (data) => {
                    system.clearRun(timer);
                    resolve(data);
                },
                reject
            });

            system.run(() => {
                world.getDimension("overworld").runCommand(
                    `scriptevent seudp:udp ${this.safeStringify(datapack)}`
                );
            });
        });
    }

    sendPacketNoWait(datapack) {
        system.run(() => {
            world.getDimension("overworld").runCommand(
                `scriptevent seudp:udp ${this.safeStringify(datapack)}`
            );
        });
    }

    registerPlugin() {
        const datapack = {
            type: "register_plugin",
            sender: `${this.namespace}:${this.name}`,
            receiver: "seudp:server",
            value: {
                namespace: this.namespace,
                name: this.name,
                description: this.description,
            }
        };

        return this.sendPacket(datapack);
    }

    queryEntityProperty(entity_id,property) {
        const datapack = {
            type: "quest_entity_property",
            sender: `${this.namespace}:${this.name}`,
            receiver: "seudp:server",
            value: {
                id: entity_id,
                property:property
            }
        };

        return this.sendPacket(datapack, timeout)
    }

    reply(receiver, uuid, value) {
        const datapack = {
            type: "response",
            uuid: generateUUID(),
            replyfor: uuid,
            sender: "seudp:server",
            receiver: receiver,
            value: value
        }

        this.sendPacketNoWait(datapack);
    }
}


export function findPlayerByName(name) {
    const searchName = name.toLowerCase().replaceAll(" ", "-");

    let player;

    for (const pl of world.getPlayers()) {
        const lowercaseName = pl.name.toLowerCase().replaceAll(" ", "-");
        const lowercaseNameTag = pl.nameTag.toLowerCase().replaceAll(" ", "-");
        if (searchName !== lowercaseName && searchName !== lowercaseNameTag) continue;

        // Found a valid player
        player = pl;
        break;
    }

    return player;
}

export function findPlayerByID(id) {

    let player;

    for (const pl of world.getPlayers()) {
        if (pl.id!==id) continue;

        // Found a valid player
        player = pl;
        break;
    }

    return player;
}

export const seNetwork = new seudpClient({ namespace: "blarion", name: "blarion_main", description: "Blarion Anticheat Main" });

seNetwork.registerPlugin().then((status) => {

    let couldRun = true;

    if (status !== null) {
        if (status) world.sendMessage("§a◆ §r§9[§bBlarion§9]§r Blarion AntiCheat has successfully registered");
        else {
            world.sendMessage("§e◆ §r§9[§bBlarion§9]§r Received §cDISABLE§f packet from SEUDP sever, plugin is shutting down...");
            couldRun = false;
        }
    }
    else world.sendMessage("§c◆ §r§9[§bBlarion§9]§r Failed to register Blarion AntiCheat");

    if (couldRun) {
        system.runTimeout(() => {
            if (config.resetDp) {
                config.resetDp = false;
                console.warn("World Dynamic Property Is Resetting...");
                world.setDynamicProperty("config", JSON.stringify(config));
                console.warn("World Dynamic Property Reset Successful!");
            }

            const dpConfig = world.getDynamicProperty("config"); // Object
            if (dpConfig) {
                const parsedConfig = JSON.parse(dpConfig);

                for (const item of Object.keys(parsedConfig)) {
                    config[item] = parsedConfig[item];
                }

                console.warn("Loaded Blarion Config from Dynamic Properties");
            }

            import("./main.js");
            import("./behavior_checks.js");
        }, 60);
    }
});

seNetwork.afterEvents.packetReceive.subscribe(({ sender, type, value }) => {
    world.sendMessage(`[SEUDP Client] Received packet from "${sender}" of "${type}"\n${JSON.stringify(value)}`);
})
